const test = require("node:test");
const assert = require("node:assert/strict");
const register = require("../dist/typescript.js");

function fixture(reg = register) {
    let handler, permission, endpoint;
    reg({
        httpAdmin: {
            get() {},
            post(route, auth, callback) { endpoint = route; permission = auth.permission; handler = callback; }
        },
        auth: { needsPermission(value) { return Object.assign(() => {}, { permission: value }); } },
        nodes: { registerType() {} }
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
