const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const register = require("../dist/typescript.js");

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-types-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const settings = { userDir: dir, functionExternalModules: true };
    fs.mkdirSync(path.join(dir, "node_modules"));
    let handler, permission, endpoint;
    register({
        settings,
        auth: { needsPermission(value) { permission = value; return () => {}; } },
        httpAdmin: { get(route, _auth, callback) { endpoint = route; handler = callback; } },
        nodes: { registerType() {} }
    });
    function write(file, content) {
        const absolute = path.join(dir, file);
        fs.mkdirSync(path.dirname(absolute), { recursive: true });
        fs.writeFileSync(absolute, content);
        return absolute;
    }
    function pkg(name, manifest, files) {
        const root = "node_modules/" + name + "/";
        write(root + "package.json", JSON.stringify({ name, version: "1.0.0", ...manifest }));
        for (const [file, text] of Object.entries(files)) write(root + file, text);
    }
    function request(modules) {
        let status = 200, body, cacheControl;
        const res = {
            set(name, value) { if (name === "Cache-Control") cacheControl = value; return this; },
            status(value) { status = value; return this; },
            json(value) { body = value; return this; }
        };
        handler({ query: { modules: JSON.stringify(modules) } }, res);
        return { status, body, cacheControl };
    }
    return { dir, settings, permission, endpoint, write, pkg, request };
}

test("admin route requires flow write and validates requests", t => {
    const f = fixture(t);
    assert.equal(f.permission, "flows.write");
    assert.equal(f.endpoint, "/node-red-contrib-ts/module-types");
    for (const invalid of [[], "../private", ["../private"], ["https://example.com"], ["/etc/passwd"], ["a/../b"], ["name@1.2.3"], Array(17).fill("a")]) {
        assert.equal(f.request(invalid).status, 400);
    }
    f.settings.functionExternalModules = false;
    assert.equal(f.request(["abc"]).status, 403);
    f.settings.functionExternalModules = true;
    f.settings.externalModules = { modules: { allowList: ["allowed*"], denyList: ["allowed-secret"] } };
    assert.equal(f.request(["abc"]).status, 403);
    assert.equal(f.request(["allowed-secret"]).status, 403);
    assert.equal(f.request(["allowed-demo"]).status, 200);
});

test("loads CJS and ESM declarations, transitive scoped dependencies and manifests without runtime execution", t => {
    const f = fixture(t);
    f.pkg("@scope/helper", { types: "./index.d.ts" }, {
        "index.d.ts": "export interface Helper { value: string; }"
    });
    f.pkg("sample", {
        exports: { ".": {
            require: { types: "./index.d.cts", default: "./index.cjs" },
            import: { types: "./index.d.mts", default: "./index.mjs" }
        } },
        scripts: { secret: "not-for-editor" }
    }, {
        "index.d.cts": 'export { make } from "./nested.cjs";',
        "nested.d.cts": 'import type { Helper } from "@scope/helper"; export declare function make(): Helper;',
        "index.d.mts": "export declare const esm: number;",
        "index.cjs": 'throw new Error("DO NOT EXECUTE");',
        "index.mjs": 'throw new Error("DO NOT EXECUTE");'
    });
    const result = f.request(["sample", "node:crypto"]);
    assert.equal(result.status, 200);
    assert.equal(result.cacheControl, "no-store");
    assert.equal(result.body.modules.find(m => m.module === "sample").status, "loaded");
    assert.equal(result.body.modules.find(m => m.module === "node:crypto").status, "builtin");
    const files = result.body.files;
    for (const file of ["sample/index.d.cts", "sample/nested.d.cts", "sample/index.d.mts", "@scope/helper/index.d.ts", "sample/package.json", "@scope/helper/package.json"]) {
        assert.ok(files["node_modules/" + file], file);
    }
    assert.ok(!files["node_modules/sample/index.cjs"]);
    assert.ok(!JSON.parse(files["node_modules/sample/package.json"]).scripts);
});

test("uses installed DefinitelyTyped declarations and handles missing packages", t => {
    const f = fixture(t);
    f.pkg("untyped", { main: "index.js" }, { "index.js": "module.exports = {};" });
    f.pkg("@types/untyped", { types: "index.d.ts" }, { "index.d.ts": "export declare const value: number;" });
    const result = f.request(["untyped", "missing"]);
    assert.equal(result.status, 200);
    assert.equal(result.body.modules.find(m => m.module === "untyped").status, "loaded");
    assert.equal(result.body.modules.find(m => m.module === "missing").status, "unavailable");
    assert.ok(result.body.files["node_modules/@types/untyped/index.d.ts"]);
});

test("rejects escaping references and symlinks, never returns arbitrary file contents", t => {
    const f = fixture(t);
    f.write("private.d.ts", 'declare const privateSecret: "TOP_SECRET";');
    f.pkg("escape", { types: "index.d.ts" }, {
        "index.d.ts": '/// <reference path="../../private.d.ts" />\nexport declare const value: number;'
    });
    f.write("outside/package.json", '{"name":"linked","types":"index.d.ts"}');
    f.write("outside/index.d.ts", 'declare const hidden: "TOP_SECRET";');
    fs.symlinkSync(path.join(f.dir, "outside"), path.join(f.dir, "node_modules/linked"), "dir");
    f.pkg("fake", { types: "index.d.ts" }, { "secret.txt": "TOP_SECRET" });
    fs.symlinkSync(path.join(f.dir, "node_modules/fake/secret.txt"), path.join(f.dir, "node_modules/fake/index.d.ts"));
    const result = f.request(["escape", "linked", "fake"]);
    assert.equal(result.status, 200);
    assert.ok(!JSON.stringify(result.body.files).includes("TOP_SECRET"));
    assert.equal(result.body.modules.find(m => m.module === "linked").status, "unavailable");
    assert.equal(result.body.modules.find(m => m.module === "fake").status, "unavailable");
});

test("cache notices changed declarations and missing modules can be retried", t => {
    const f = fixture(t);
    f.pkg("cached", { types: "index.d.ts" }, { "index.d.ts": "export declare const x: number;" });
    const key = "node_modules/cached/index.d.ts";
    assert.match(f.request(["cached"]).body.files[key], /number/);
    f.write(key, "export declare const x: string; // changed");
    assert.match(f.request(["cached"]).body.files[key], /string/);
    assert.equal(f.request(["later"]).body.modules[0].status, "unavailable");
    f.pkg("later", { types: "index.d.ts" }, { "index.d.ts": "export declare const x: number;" });
    assert.equal(f.request(["later"]).body.modules[0].status, "loaded");
});

test("oversized files produce a bounded, generic error", t => {
    const f = fixture(t);
    f.pkg("large", { types: "index.d.ts" }, { "index.d.ts": " ".repeat(1024 * 1024 + 1) });
    const result = f.request(["large"]);
    assert.equal(result.status, 422);
    assert.ok(!JSON.stringify(result.body).includes(f.dir));
});
