const test = require("node:test");
const assert = require("node:assert/strict");
const register = require("../dist/typescript.js");

function fixture(reg = register, settings = {}) {
    let handler, permission, endpoint;
    reg({
        httpAdmin: {
            get() {},
            post(route, auth, callback) { endpoint = route; permission = auth.permission; handler = callback; }
        },
        auth: { needsPermission(value) { return Object.assign(() => {}, { permission: value }); } },
        nodes: { registerType() {} }, settings
    });
    async function request(body) {
        let status = 200, result, cache;
        await handler({ body }, {
            set(key, value) { if (key === "Cache-Control") cache = value; return this; },
            status(value) { status = value; return this; },
            json(value) { result = value; return this; }
        });
        return { status, result, cache };
    }
    return { permission, endpoint, request };
}

test("lint endpoint requires flows.write and rejects invalid input and oversized sources", async () => {
    const f = fixture();
    assert.equal(f.endpoint, "/node-red-contrib-ts/lint");
    assert.equal(f.permission, "flows.write");
    for (const body of [null, {}, { code: 4, kind: "function" },
        { code: "return msg;", kind: "unknown" },
        { code: "", kind: "function", rules: { "arbitrary-plugin/rule": "error" } },
        { code: "", kind: "function", rules: { "prefer-const": "critical" } }]) {
        const reply = await f.request(body);
        assert.equal(reply.status, 400);
        assert.equal(reply.cache, "no-store");
    }
    assert.equal((await f.request({ code: " ".repeat(65537), kind: "function" })).status, 413);
});

test("lint supports async Node-RED snippets and maps diagnostics to original source", async () => {
    const f = fixture();
    const { status, result } = await f.request({
        code: "let value: any = await Promise.resolve(1);\nmsg.payload = value;\nreturn msg;",
        kind: "function"
    });
    assert.equal(status, 200);
    assert.equal(result.eslintVersion, "10.17.0");
    const explicit = result.diagnostics.find(d => d.ruleId === "@typescript-eslint/no-explicit-any");
    const preferConst = result.diagnostics.find(d => d.ruleId === "prefer-const");
    assert.equal(explicit.line, 1);
    assert.equal(explicit.severity, "error");
    assert.equal(explicit.column, 12);
    assert.equal(preferConst.line, 1);
    assert.equal(preferConst.severity, "warning");
    assert.equal(result.diagnostics.length, 2);
    for (const kind of ["initialize", "finalize"]) {
        const r = await f.request({ kind, code: "await Promise.resolve();\nreturn;" });
        assert.equal(r.status, 200);
        assert.deepEqual(r.result.diagnostics, []);
    }
});

test("rule levels preserve ESLint IDs and Off disables a rule", async () => {
    const f = fixture();
    const { status, result } = await f.request({
        kind: "function",
        code: "let value: any = 1;\ndebugger;\nmsg.payload = value!;\nreturn msg;",
        rules: {
            "@typescript-eslint/no-explicit-any": "off",
            "prefer-const": "info",
            "no-debugger": "error",
            "@typescript-eslint/no-non-null-assertion": "hint"
        }
    });
    assert.equal(status, 200);
    assert.deepEqual(Object.fromEntries(result.diagnostics.map(d => [d.ruleId, d.severity])), {
        "prefer-const": "info", "no-debugger": "error", "@typescript-eslint/no-non-null-assertion": "hint"
    });
});

test("lint does not execute source or permit inline configuration to disable rules", async () => {
    const f = fixture();
    const { status, result } = await f.request({
        kind: "function",
        code: "/* eslint-disable @typescript-eslint/no-explicit-any */\nconst x: any = 1;\nthrow new Error('DO NOT EXECUTE');"
    });
    assert.equal(status, 200);
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0].ruleId, "@typescript-eslint/no-explicit-any");
    assert.equal(result.diagnostics[0].line, 2);
});

test("parser errors are reported within original source, including synthetic EOF", async () => {
    const f = fixture();
    for (const code of ["const = 1;", "const x = {"]) {
        const { status, result } = await f.request({ kind: "function", code });
        assert.equal(status, 200);
        assert.equal(result.diagnostics.length, 1);
        const d = result.diagnostics[0];
        assert.equal(d.ruleId, null);
        assert.equal(d.severity, "error");
        assert.equal(d.line, 1);
        assert.ok(d.column >= 1 && d.column <= code.length + 1);
    }
});

test("lint bounds response diagnostic count", async () => {
    const f = fixture();
    const { status, result } = await f.request({ kind: "function", code: "debugger;\n".repeat(205) });
    assert.equal(status, 200);
    assert.equal(result.diagnostics.length, 200);
    assert.equal(result.truncated, true);
});

test("optional missing ESLint returns an advisory error rather than breaking registration", async () => {
    const Module = require("node:module");
    const originalLoad = Module._load;
    const entry = require.resolve("../dist/typescript.js");
    const old = require.cache[entry];
    delete require.cache[entry];
    Module._load = function (id, ...args) {
        if (id === "eslint") throw Error("not installed");
        return originalLoad.call(this, id, ...args);
    };
    try {
        const f = fixture(require(entry));
        const { status } = await f.request({ kind: "function", code: "return msg;" });
        assert.equal(status, 503);
    } finally {
        Module._load = originalLoad;
        if (old) require.cache[entry] = old;
        else delete require.cache[entry];
    }
});

const typedRules = { "@typescript-eslint/no-floating-promises": "error", "@typescript-eslint/await-thenable": "warning" };
const typedContext = (libs = [], declare = "", overrides = {}) => ({ libs, declare, strict: true, overrides });

test("typed worker distinguishes Promise calls, custom declarations, native aliases and non-thenables", async () => {
    const f = fixture();
    const { status, result } = await f.request({ kind: "function", rules: typedRules,
        context: typedContext([{ var: "fs", module: "node:fs/promises" }], "declare const service: { save(): Promise<number> };"),
        code: 'Promise.resolve(1);\nawait Promise.resolve(2);\nfs.readFile("sample");\nservice.save();\nawait 3;\nvoid Promise.resolve(3);\nPromise.resolve(1).catch(() => {});\nreturn msg;' });
    assert.equal(status, 200);
    assert.deepEqual(result.typed, { status: "complete", missing: [] });
    assert.deepEqual(result.diagnostics.map(d => [d.ruleId, d.line, d.severity]), [
        ["@typescript-eslint/no-floating-promises", 1, "error"], ["@typescript-eslint/no-floating-promises", 3, "error"],
        ["@typescript-eslint/no-floating-promises", 4, "error"], ["@typescript-eslint/await-thenable", 5, "warning"]
    ]);
});

test("typed worker resolves local and NODE_PATH packages without executing package JS, honours deny policy", async () => {
    const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nr-ts-typed-'));
    const external = path.join(root, 'external', 'node_modules');
    const previous = process.env.NODE_PATH;
    const createPackage = (parent, name) => {
        const p = path.join(parent, name); fs.mkdirSync(p, { recursive: true });
        fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ name, version: '1.0.0', types: 'index.d.cts', main: 'index.cjs' }));
        fs.writeFileSync(path.join(p, 'index.d.cts'), 'export declare function save(): Promise<number>;');
        fs.writeFileSync(path.join(p, 'index.cjs'), 'throw new Error("must not execute");');
    };
    try {
        createPackage(path.join(root, 'node_modules'), 'local-api'); createPackage(external, 'external-api');
        process.env.NODE_PATH = external;
        const context = typedContext([{ var: 'a', module: 'local-api' }, { var: 'b', module: 'external-api' }]);
        const secret = path.join(root, 'outside.d.ts');
        fs.writeFileSync(secret, 'declare function outside(): Promise<void>;');
        context.declare = `/// <reference path=${JSON.stringify(secret)} />`;
        const input = { context, kind: 'function', rules: typedRules, code: 'a.save();\nb.save();\nawait a.save();\noutside();\nreturn msg;' };
        const result = await fixture(register, { userDir: root }).request(input);
        assert.equal(result.status, 200); assert.equal(result.result.typed.status, 'complete');
        assert.deepEqual(result.result.diagnostics.map(d => d.line), [1, 2]);
        const denied = await fixture(register, { userDir: root, externalModules: { modules: { denyList: ['external-api'] } } }).request(input);
        assert.equal(denied.status, 200); assert.equal(denied.result.typed.status, 'partial');
        assert.deepEqual(denied.result.typed.missing, ['external-api']);
        assert.deepEqual(denied.result.diagnostics.map(d => d.line), [1]);
    } finally { if (previous === undefined) delete process.env.NODE_PATH; else process.env.NODE_PATH = previous; fs.rmSync(root, { recursive: true, force: true }); }
});

test("typed lint context rejects paths, unknown compiler options and oversized declarations", async () => {
    const f = fixture();
    for (const context of [typedContext([{ var: 'api', module: '../secret' }]), typedContext([], '', { paths: true }), typedContext([], ' '.repeat(65537)), typedContext([{ var: 'a; process.exit()', module: 'zod' }])]) {
        const reply = await f.request({ kind: 'function', code: 'return msg;', rules: typedRules, context });
        assert.equal(reply.status, 400);
    }
});

test("typed worker respects strictNullChecks and custom declarations; inline disable cannot bypass policy", async () => {
    const f = fixture();
    const context = typedContext([], 'declare const maybe: Promise<number> | undefined;');
    const code = '/* eslint-disable @typescript-eslint/no-floating-promises */\nPromise.resolve(1);\nawait maybe;';
    const result = await f.request({ code, kind: 'initialize', rules: typedRules, context });
    assert.equal(result.status, 200);
    assert.ok(result.result.diagnostics.some(d => d.line === 2 && d.ruleId === '@typescript-eslint/no-floating-promises'));
    assert.equal(result.result.diagnostics.some(d => d.line === 3), false);
});

test('missing typed worker falls back to syntax diagnostics with explicit status', async () => {
    const fs = require('node:fs'), path = require('node:path');
    const folder = fs.mkdtempSync(path.join(__dirname, '../dist/no-worker-'));
    try {
        const entry = path.join(folder, 'typescript.js');
        fs.copyFileSync(require.resolve('../dist/typescript.js'), entry);
        const r = await fixture(require(entry)).request({ kind: 'function', rules: typedRules, code: 'let x: any = 1;\nPromise.resolve(x);' });
        assert.equal(r.status, 200); assert.equal(r.result.typed.status, 'unavailable');
        assert.deepEqual(r.result.diagnostics.map(d => d.ruleId).sort(), ['@typescript-eslint/no-explicit-any', 'prefer-const']);
        delete require.cache[entry];
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});

const expandedRules = {
    "@typescript-eslint/no-misused-promises": "error",
    "@typescript-eslint/no-unnecessary-condition": "warning",
    "@typescript-eslint/no-unnecessary-type-assertion": "info",
    "@typescript-eslint/no-unsafe-member-access": "hint",
    "@typescript-eslint/no-unsafe-assignment": "error"
};
const expandedDeclare = [
    "declare function registerHandler(callback: () => void): void;",
    "declare function getQuantity(): number;",
    "declare function getMaybeQuantity(): number | undefined;"
].join("\n");
const expandedCode = [
    "const raw = msg.payload;",
    "node.warn(raw.quantity);",
    "registerHandler(async () => { await Promise.resolve(); });",
    "const quantity = getQuantity();",
    "if (quantity !== undefined) node.warn(quantity);",
    "const copy = quantity as number;",
    "const maybe = getMaybeQuantity();",
    "if (maybe !== undefined) node.warn(maybe);",
    "const safe: unknown = msg.payload;",
    "registerHandler(() => node.warn(copy));",
    "msg.payload = 20;",
    "return msg;"
].join("\n");
const expectedExpanded = [
    ["@typescript-eslint/no-unsafe-assignment", 1, "error"],
    ["@typescript-eslint/no-unsafe-member-access", 2, "hint"],
    ["@typescript-eslint/no-misused-promises", 3, "error"],
    ["@typescript-eslint/no-unnecessary-condition", 5, "warning"],
    ["@typescript-eslint/no-unnecessary-type-assertion", 6, "info"]
];
const findings = result => result.diagnostics.map(d => [d.ruleId, d.line, d.severity]);

test("Rev13 rules are all Off by default; legacy requests remain syntax-only", async () => {
    const f = fixture();
    for (const rules of [undefined, Object.fromEntries(Object.keys(expandedRules).map(id => [id, "off"]))]) {
        const { status, result } = await f.request({ kind: "function", code: expandedCode, rules });
        assert.equal(status, 200);
        assert.equal(result.typed, undefined);
        assert.deepEqual(result.diagnostics, []);
    }
});

test("five new typed rules detect unsafe operations and avoid flagging safe alternatives", async () => {
    const { status, result } = await fixture().request({ kind: "function", code: expandedCode,
        rules: expandedRules, context: typedContext([], expandedDeclare) });
    assert.equal(status, 200);
    assert.deepEqual(result.typed, { status: "complete", missing: [] });
    assert.deepEqual(findings(result), expectedExpanded);
    for (const d of result.diagnostics) assert.ok(d.endLine >= d.line && d.endColumn > d.column);
});

test("strictNullChecks prerequisite skips only unnecessary-condition; explicit overrides work in both directions", async () => {
    const f = fixture();
    const input = { kind: "function", code: expandedCode, rules: expandedRules };
    const disabled = await f.request({ ...input, context: typedContext([], expandedDeclare, { strictNullChecks: false }) });
    assert.equal(disabled.status, 200);
    assert.deepEqual(disabled.result.typed, { status: "partial", missing: [], skipped: ["@typescript-eslint/no-unnecessary-condition"] });
    assert.deepEqual(findings(disabled.result), expectedExpanded.filter(row => row[0] !== "@typescript-eslint/no-unnecessary-condition"));
    const enabled = await f.request({ ...input, context: { ...typedContext([], expandedDeclare, { strictNullChecks: true }), strict: false } });
    assert.equal(enabled.status, 200);
    assert.deepEqual(enabled.result.typed, { status: "complete", missing: [] });
    assert.deepEqual(findings(enabled.result), expectedExpanded);
});

test("a single new rule independently activates typed lint and resolves native and custom declarations", async () => {
    const { status, result } = await fixture().request({
        kind: "function",
        rules: { "@typescript-eslint/no-unsafe-assignment": "warning" },
        context: typedContext([{ var: "pathLib", module: "node:path" }], "declare function getUntyped(): any;"),
        code: 'const x = getUntyped();\nconst safe: unknown = getUntyped();\nconst file = pathLib.join("/config", "inventory");\nmsg.payload = file;\nreturn msg;'
    });
    assert.equal(status, 200);
    assert.deepEqual(result.typed, { status: "complete", missing: [] });
    assert.deepEqual(findings(result), [["@typescript-eslint/no-unsafe-assignment", 1, "warning"]]);
});
