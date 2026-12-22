const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');
const source = buildSync({ entryPoints: [require.resolve('../src/lint-editor.ts')], bundle: true, platform: 'node', format: 'cjs', write: false }).outputFiles[0].text;
const OWNER = 'node-red-contrib-ts-eslint';
function fixture() {
    const controls = new Map(), requests = [], timers = new Map(), markers = new Map();
    let nextTimer = 0;
    function control() {
        const events = {}, props = {}; let value, content;
        return {
            val(v) { if (arguments.length) { value = v; return this; } return value; },
            prop(k, v) { if (arguments.length > 1) { props[k] = v; return this; } return props[k]; },
            text(v) { if (arguments.length) { content = v; return this; } return content; },
            empty() { return this; }, css() { return this; }, appendTo() { return this; },
            attr(k, v) { if (k === 'id') controls.set('#' + v, this); return this; },
            on(k, fn) { events[k] = fn; return this; }, trigger(k) { events[k]?.(); }
        };
    }
    function $(selector) {
        if (selector.startsWith('<')) return control();
        if (!controls.has(selector)) controls.set(selector, control());
        return controls.get(selector);
    }
    $.ajax = options => {
        let done, fail;
        const req = { options, aborted: false,
            done(fn) { done = fn; return this; }, fail(fn) { fail = fn; return this; },
            abort() { this.aborted = true; fail?.({}, 'abort'); },
            resolve(diagnostics, truncated = false, typed) { done({ diagnostics, truncated, typed }); },
            reject(status) { fail({ status }, 'error'); }
        };
        requests.push(req); return req;
    };
    const monaco = { MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 }, editor: {
        setModelMarkers(model, owner, results) {
            if (!markers.has(model)) markers.set(model, new Map());
            markers.get(model).set(owner, results);
        }
    } };
    const module = { exports: {} };
    new Function('module', 'exports', 'require', 'window', '$', 'setTimeout', 'clearTimeout', source)(module, module.exports, require, { monaco }, $, (fn, delay) => {
        assert.equal(delay, 600); timers.set(++nextTimer, fn); return nextTimer;
    }, id => timers.delete(id));
    function makeModel(value = 'let value: any = 1;') {
        let version = 1, disposed = false, nextDecoration = 0; const decorations = new Map();
        const changes = new Set(), disposal = new Set();
        function subscribe(set, fn) { set.add(fn); return { dispose() { set.delete(fn); } }; }
        const model = {
            getValue: () => value, getVersionId: () => version, isDisposed: () => disposed,
            getLineCount: () => value.split('\n').length,
            getLineMaxColumn: line => value.split('\n')[line - 1].length + 1,
            onDidChangeContent: fn => subscribe(changes, fn), onWillDispose: fn => subscribe(disposal, fn),
            change(newValue) { value = newValue; version++; [...changes].forEach(fn => fn()); },
            dispose() { [...disposal].forEach(fn => fn()); disposed = true; },
            listeners: () => changes.size + disposal.size,
            deltaDecorations(old, next) { old.forEach(id => decorations.delete(id)); return next.map(d => { const id = 'dec-' + ++nextDecoration; decorations.set(id, d); return id; }); },
            decorations: () => [...decorations.values()]
        };
        return model;
    }
    function flush() { for (const [id, fn] of [...timers]) { if (timers.delete(id)) fn(); } }
    function attach(owner, model, suffix = 'editor', glyphMargin = false) {
        const options = { glyphMargin }, disposal = new Set();
        const editor = { type: 'monaco', getModel: () => model, getRawOptions: () => ({ ...options }),
            updateOptions: value => Object.assign(options, value),
            onDidDispose(fn) { disposal.add(fn); return { dispose() { disposal.delete(fn); } }; },
            dispose() { [...disposal].forEach(fn => fn()); } };
        module.exports.attachLintEditor(owner, editor, 'node/' + suffix);
        return editor;
    }
    return { ...module.exports, $, requests, flush, makeModel, attach, markers: (model, owner = OWNER) => markers.get(model)?.get(owner), setMarkers: monaco.editor.setModelMarkers };
}
function diagnostic(ruleId, severity) { return { ruleId, severity, message: 'Test diagnostic', line: 1, column: 1, endLine: 1, endColumn: 4 }; }

test('editor is opt-in; all four displayed severities and original rule codes are independent of TS markers', () => {
    const f = fixture(), owner = {}, model = f.makeModel();
    f.prepareLintSession(owner); f.attach(owner, model); f.flush();
    assert.equal(f.requests.length, 0);
    f.setMarkers(model, 'typescript', [{ code: 'TS2322' }]);
    f.$('#node-input-lintEnabled').prop('checked', true).trigger('change'); f.flush();
    assert.equal(f.requests.length, 1);
    f.requests[0].resolve([
        diagnostic('@typescript-eslint/no-explicit-any', 'error'), diagnostic('prefer-const', 'warning'),
        diagnostic('no-var', 'info'), diagnostic('@typescript-eslint/no-non-null-assertion', 'hint'),
        diagnostic('no-debugger', 'off'), diagnostic('not-allowed', 'error')
    ]);
    assert.deepEqual(f.markers(model).map(m => [m.severity, m.source, m.code]), [
        [8, 'ESLint · Error', '@typescript-eslint/no-explicit-any'], [4, 'ESLint · Warning', 'prefer-const'],
        [2, 'ESLint · Information', 'no-var'], [1, 'ESLint · Hint', '@typescript-eslint/no-non-null-assertion']
    ]);
    assert.equal(f.$('#node-ts-lint-status').text(), 'ESLint: 4 diagnostics.');
    assert.equal(model.decorations().length, 1); assert.match(model.decorations()[0].options.glyphMarginClassName, /nr-ts-lint-error/);
    f.$('#node-input-lintEnabled').prop('checked', false).trigger('change'); f.flush();
    assert.deepEqual(f.markers(model), []); assert.deepEqual(model.decorations(), []); assert.deepEqual(f.markers(model, 'typescript'), [{ code: 'TS2322' }]);
    f.endLintSession(owner); assert.equal(model.listeners(), 0);
});

test('editor debounces edits, aborts stale requests, ignores late replies and clears markers at session close', () => {
    const f = fixture(), owner = { lintEnabled: true }, model = f.makeModel();
    f.prepareLintSession(owner); f.attach(owner, model); f.attach(owner, model); f.flush();
    assert.equal(f.requests.length, 1); assert.equal(model.listeners(), 2);
    model.change('const v: any = 3;'); model.change('const v = 3;'); f.flush();
    assert.equal(f.requests.length, 2); assert.equal(f.requests[0].aborted, true);
    assert.equal(JSON.parse(f.requests[1].options.data).code, 'const v = 3;');
    f.requests[0].resolve([diagnostic('prefer-const', 'warning')]); assert.deepEqual(f.markers(model), []);
    f.requests[1].resolve([diagnostic('no-var', 'hint')]); assert.equal(f.markers(model).length, 1);
    model.change('const v = 4;'); f.flush(); f.endLintSession(owner);
    assert.equal(f.requests[2].aborted, true); assert.equal(model.listeners(), 0);
    const owner2 = { lintEnabled: true }, model2 = f.makeModel();
    f.prepareLintSession(owner2); f.attach(owner2, model2); f.flush();
    f.requests[2].resolve([diagnostic('no-var', 'error')]);
    assert.deepEqual(f.markers(model), []); assert.deepEqual(f.markers(model2), []);
    f.requests[3].resolve([]); assert.equal(f.$('#node-ts-lint-status').text(), 'ESLint: 0 diagnostics.');
});

test('only executable tabs are linted, disposal cancels requests, rule updates reset safely', () => {
    const f = fixture(), owner = { lintEnabled: true }, init = f.makeModel(), stop = f.makeModel(), declarations = f.makeModel();
    f.prepareLintSession(owner); f.attach(owner, init, 'initEditor'); f.attach(owner, stop, 'finalizeEditor'); f.attach(owner, declarations, 'declareEditor'); f.flush();
    assert.deepEqual(f.requests.map(r => JSON.parse(r.options.data).kind), ['initialize', 'finalize']);
    assert.equal(declarations.listeners(), 2);
    init.dispose(); assert.equal(f.requests[0].aborted, true); assert.equal(init.listeners(), 0);
    f.requests[1].reject(503); assert.match(f.$('#node-ts-lint-status').text(), /unavailable/);
    f.$('#node-ts-lint-rule-0').val('off').trigger('change'); f.flush();
    assert.equal(JSON.parse(f.requests[2].options.data).rules['@typescript-eslint/no-explicit-any'], 'off');
    f.$('#node-ts-lint-reset').trigger('click'); f.flush();
    assert.equal(JSON.parse(f.requests[3].options.data).rules['@typescript-eslint/no-explicit-any'], 'error');
    f.endLintSession(owner); assert.equal(stop.listeners(), 0); assert.equal(declarations.listeners(), 0);
});

test('typed requests include current context, recheck after declaration/compiler changes and clean all glyphs', () => {
    const f = fixture(), owner = { lintEnabled: true, lintRules: { '@typescript-eslint/no-floating-promises': 'error' } }, code = f.makeModel('someApi();\nawait 1;\nlet value = 2;\nvalue!;'), declaration = f.makeModel('declare function someApi(): Promise<void>;');
    let strict = true;
    f.prepareLintSession(owner, () => ({ libs: [], declare: declaration.getValue(), strict, overrides: {} }));
    f.attach(owner, code); f.attach(owner, declaration, 'declareEditor'); f.flush();
    assert.equal(f.requests.length, 1);
    assert.equal(JSON.parse(f.requests[0].options.data).context.declare, declaration.getValue());
    f.requests[0].resolve([
        diagnostic('@typescript-eslint/no-floating-promises', 'error'),
        { ...diagnostic('@typescript-eslint/await-thenable', 'warning'), line: 2, endLine: 2 },
        { ...diagnostic('prefer-const', 'info'), line: 3, endLine: 3 },
        { ...diagnostic('@typescript-eslint/no-non-null-assertion', 'hint'), line: 4, endLine: 4 }
    ]);
    assert.deepEqual(code.decorations().map(d => d.options.glyphMarginClassName.split(' ').pop()), ['nr-ts-lint-error', 'nr-ts-lint-warning', 'nr-ts-lint-info', 'nr-ts-lint-hint']);
    declaration.change('declare function someApi(): void;'); f.flush();
    assert.equal(f.requests.length, 2); assert.deepEqual(code.decorations(), []);
    strict = false; f.refreshLintContext(owner); f.flush();
    assert.equal(f.requests[1].aborted, true);
    assert.equal(JSON.parse(f.requests[2].options.data).context.strict, false);
    f.requests[1].resolve([diagnostic('no-var', 'error')]); assert.deepEqual(code.decorations(), []);
    f.endLintSession(owner); assert.deepEqual(code.decorations(), []); assert.equal(declaration.listeners(), 0);
});

test('icon preference is default on for legacy nodes, toggles without re-linting, preserves diagnostic markers and margin', () => {
    const f = fixture(), owner = { lintEnabled: true }, model = f.makeModel(), stop = f.makeModel();
    f.prepareLintSession(owner);
    const mainEditor = f.attach(owner, model), stopEditor = f.attach(owner, stop, 'finalizeEditor', true);
    const icons = f.$('#node-input-lintShowIcons');
    assert.equal(icons.prop('checked'), true);
    assert.equal(mainEditor.getRawOptions().glyphMargin, true);
    f.flush(); assert.equal(f.requests.length, 2);
    f.setMarkers(model, 'typescript', [{ code: 'TS2322' }]);
    const otherDecorations = model.deltaDecorations([], [{ options: { glyphMarginClassName: 'some-other-icon' } }]);
    f.requests[0].resolve([diagnostic('prefer-const', 'warning')]);
    f.requests[1].resolve([diagnostic('no-var', 'error')]);
    assert.equal(model.decorations().length, 2); assert.equal(stop.decorations().length, 1);
    const previousMarkers = f.markers(model), previousStopMarkers = f.markers(stop);
    const previousStatus = f.$('#node-ts-lint-status').text();
    icons.prop('checked', false).trigger('change'); f.flush();
    assert.equal(f.requests.length, 2); assert.strictEqual(f.markers(model), previousMarkers); assert.strictEqual(f.markers(stop), previousStopMarkers);
    assert.equal(f.$('#node-ts-lint-status').text(), previousStatus);
    assert.deepEqual(model.decorations().map(d => d.options.glyphMarginClassName), ['some-other-icon']); assert.deepEqual(stop.decorations(), []);
    assert.deepEqual(f.markers(model, 'typescript'), [{ code: 'TS2322' }]);
    assert.equal(mainEditor.getRawOptions().glyphMargin, false); assert.equal(stopEditor.getRawOptions().glyphMargin, true);
    icons.prop('checked', true).trigger('change'); f.flush();
    assert.equal(f.requests.length, 2); assert.equal(model.decorations().length, 2); assert.equal(stop.decorations().length, 1);
    assert.equal(mainEditor.getRawOptions().glyphMargin, true);
    f.endLintSession(owner);
    assert.equal(mainEditor.getRawOptions().glyphMargin, false); assert.equal(stopEditor.getRawOptions().glyphMargin, true);
    assert.deepEqual(model.decorations().map(d => d.options.glyphMarginClassName), ['some-other-icon']);
    model.deltaDecorations(otherDecorations, []);
});

test('saved icon preference off and in-flight typed reply respect current preference; ESLint remains independent', () => {
    const f = fixture(), owner = { lintEnabled: true, lintShowIcons: false, lintRules: { '@typescript-eslint/no-floating-promises': 'error' } }, model = f.makeModel('Promise.resolve(1);');
    f.prepareLintSession(owner); const editor = f.attach(owner, model); f.flush();
    const icons = f.$('#node-input-lintShowIcons'); assert.equal(icons.prop('checked'), false);
    assert.equal(editor.getRawOptions().glyphMargin, false);
    assert.equal(f.requests.length, 1);
    f.requests[0].resolve([diagnostic('@typescript-eslint/no-floating-promises', 'error')]);
    assert.equal(f.markers(model).length, 1); assert.deepEqual(model.decorations(), []);
    icons.prop('checked', true).trigger('change'); f.flush(); assert.equal(f.requests.length, 1); assert.equal(model.decorations().length, 1);
    model.change('Promise.resolve(2);'); f.flush(); assert.equal(f.requests.length, 2);
    icons.prop('checked', false).trigger('change'); f.flush(); assert.equal(f.requests.length, 2); assert.equal(f.requests[1].aborted, false);
    f.requests[1].resolve([diagnostic('@typescript-eslint/no-floating-promises', 'error')]);
    assert.equal(f.markers(model).length, 1); assert.deepEqual(model.decorations(), []);
    f.$('#node-input-lintEnabled').prop('checked', false).trigger('change'); f.flush();
    assert.deepEqual(f.markers(model), []); assert.deepEqual(model.decorations(), []);
    assert.equal(icons.prop('checked'), false);
    f.$('#node-input-lintEnabled').prop('checked', true).trigger('change'); f.flush();
    assert.equal(f.requests.length, 3);
    f.requests[2].resolve([diagnostic('@typescript-eslint/no-floating-promises', 'error')]);
    assert.equal(f.markers(model).length, 1); assert.deepEqual(model.decorations(), []);
    f.endLintSession(owner); assert.equal(model.listeners(), 0);
});

test('Rev13 rules default Off on legacy nodes, can be individually enabled, and reset preserves old defaults', () => {
    const f = fixture(), owner = { lintEnabled: true, lintRules: { 'prefer-const': 'info' } }, model = f.makeModel('if (true) node.warn(1);');
    f.prepareLintSession(owner); f.attach(owner, model); f.flush();
    const ids = ['no-misused-promises', 'no-unnecessary-condition', 'no-unnecessary-type-assertion', 'no-unsafe-member-access', 'no-unsafe-assignment'].map(id => '@typescript-eslint/' + id);
    const rules = JSON.parse(f.requests[0].options.data).rules;
    assert.equal(rules['prefer-const'], 'info');
    for (const id of ids) assert.equal(rules[id], 'off');
    assert.equal(JSON.parse(f.requests[0].options.data).context, undefined);
    for (let i = 0; i < ids.length; i++) {
        assert.equal(f.$('#node-ts-lint-rule-' + (i + 8)).val(), 'off');
        f.$('#node-ts-lint-rule-' + (i + 8)).val('warning').trigger('change');
        f.flush();
        const body = JSON.parse(f.requests.at(-1).options.data);
        assert.equal(body.rules[ids[i]], 'warning');
        assert.equal(body.context.strict, false);
    }
    const last = f.requests.at(-1);
    last.resolve([diagnostic(ids[0], 'warning')], false, { status: 'partial', missing: [], skipped: [ids[1]] });
    assert.equal(f.markers(model)[0].code, ids[0]);
    assert.match(f.$('#node-ts-lint-status').text(), /no-unnecessary-condition skipped: enable strictNullChecks/);
    f.$('#node-ts-lint-reset').trigger('click'); f.flush();
    const reset = JSON.parse(f.requests.at(-1).options.data);
    assert.equal(reset.context, undefined);
    assert.equal(reset.rules['prefer-const'], 'warning');
    for (const id of ids) assert.equal(reset.rules[id], 'off');
    f.endLintSession(owner);
    assert.deepEqual(f.markers(model), []);
});
