const test = require("node:test");
const assert = require("node:assert/strict");
const register = require("../dist/typescript.js");

function createNode(useVm, scripts) {
    let ctor;
    const handlers = new Map();
    const data = new Map();
    const errors = [];
    const RED = {
        settings: {},
        nodes: {
            registerType(_name, constructor) { ctor = constructor; },
            createNode(node) {
                Object.assign(node, {
                    id: "runtime-test",
                    name: "runtime-test",
                    on(event, handler) { handlers.set(event, handler); },
                    context() { return {
                        get(key) { return data.get(key); },
                        set(key, value) { data.set(key, value); },
                        flow: {},
                        global: {}
                    }; },
                    log() {},
                    warn() {},
                    status() {},
                    error(...args) { errors.push(args); },
                    send() {}
                });
            }
        },
        async import(name) { return require(name); }
    };
    register(RED);
    new ctor({
        ...scripts,
        outputs: 1,
        useVm,
        libs: [{ module: "node:path", var: "pathLib" }]
    });
    return {
        data,
        errors,
        async input(msg) {
            const sent = [];
            await new Promise((resolve, reject) => {
                handlers.get("input")(msg, value => sent.push(value),
                    error => error ? reject(error) : resolve());
            });
            return sent;
        },
        close() {
            return new Promise(resolve => handlers.get("close")(false, resolve));
        }
    };
}

for (const useVm of [false, true]) {
    test(`async TypeScript input and lifecycle work with useVm=${useVm}`, async () => {
        const node = createNode(useVm, {
            initialize: 'await Promise.resolve(); context.set("started", true);',
            func: `
                enum State { READY = "READY" }
                const quantity: number = await Promise.resolve(15);
                msg.payload = {
                    quantity, state: State.READY,
                    path: pathLib.posix.join("/config", "inventory"),
                    started: context.get("started")
                };
                return msg;
            `,
            finalize: 'await Promise.resolve(); context.set("stopped", true);'
        });
        try {
            const result = await node.input({ _msgid: "test-message" });
            // VM objects can have different realm prototypes.
            assert.deepEqual(JSON.parse(JSON.stringify(result)), [[{
                _msgid: "test-message",
                payload: {
                    quantity: 15,
                    state: "READY",
                    path: "/config/inventory",
                    started: true
                }
            }]]);
        } finally {
            await node.close();
        }
        assert.equal(node.data.get("stopped"), true);
        assert.deepEqual(node.errors, []);
    });
}
