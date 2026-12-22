import { attachLintEditor, endLintSession, prepareLintSession, refreshLintContext } from "./lint-editor";

declare const RED: any;
declare const window: typeof globalThis & {
    monaco: any;
    tsConfigured: any;
    currentNodeInstance: any;
};

function tr(key: string, params?: Record<string, string | number>) {
    var result = RED._("node-red:" + key);
    if (params) {
        for (var k in params) {
            result = result.replace("{" + k + "}", params[k]);
        }
    }
    return result;
}

function getLabel(this: any) {
    if (this.name) return this.name;

    let script = this.func || "";
    for (
        const [key, label] of Object.entries({
            "fetch(": "🌐 Fetch",
            "fs.": "📁 File",
            "crypto.": "🔐 Crypto",
            "setTimeout": "⏰ Timer",
            "setInterval": "🔄 Loop",
            "process.": "⚙️ Process",
            "JSON.": "📄 JSON",
            "Buffer": "🔢 Buffer",
        })
    ) {
        if (script.includes(key)) return label;
    }

    // Extract keywords, limit to 20 chars
    const e = {
        const: 1,
        let: 1,
        var: 1,
        msg: 1,
        payload: 1,
        as: 1,
        any: 1,
        string: 1,
        number: 1,
        return: 1,
        null: 1,
    };
    let s = "";
    const ws = script.toLowerCase().match(/\w\w+/g) || [];
    for (let w of ws) {
        if (!e[w]) {
            e[w] = 1;
            const n = s ? s + " " + w : w;
            if (n.length <= 20) s = n;
            else break;
        }
    }
    if (s) return s;

    return "typescript";
}

function throwRequired(msg: string) {
    throw new Error(msg + " is required");
}

const customDelarePath = 'file:///custom-declare.d.ts'
// Monaco compiler defaults are shared by all TypeScript models.
let previousTsCompilerOptions: any = null;

type ExtraLibHandle = { content: string; disposable: { dispose(): void } };
type TypeSession = {
    owner: any;
    handles: Map<string, ExtraLibHandle>;
    npmPaths: Set<string>;
    key?: string;
    generation: number;
    request?: any;
    timer?: ReturnType<typeof setTimeout>;
};
let typeSession: TypeSession | undefined;

function getTsDefaults(): any {
    const monaco = window.monaco;
    return (monaco?.typescript ?? monaco?.languages?.typescript)?.typescriptDefaults;
}

function updateOwnedLib(session: TypeSession, uri: string, content: string): boolean {
    const defaults = getTsDefaults();
    if (!defaults || typeSession !== session) return false;
    const previous = session.handles.get(uri);
    if (previous?.content === content && defaults.getExtraLibs()[uri]?.content === content) return true;
    if (previous) {
        previous.disposable.dispose();
        session.handles.delete(uri);
    }
    // Never replace a library registered by another editor or extension.
    if (defaults.getExtraLibs()[uri]) return false;
    session.handles.set(uri, { content, disposable: defaults.addExtraLib(content, uri) });
    return true;
}

function disposeOwnedLib(session: TypeSession, uri: string): void {
    session.handles.get(uri)?.disposable.dispose();
    session.handles.delete(uri);
}

function clearNpmTypes(session: TypeSession): void {
    for (const uri of session.npmPaths) disposeOwnedLib(session, uri);
    session.npmPaths.clear();
}

function endTypeSession(owner: any): void {
    const session = typeSession;
    if (!session || session.owner !== owner) return;
    typeSession = undefined;
    session.generation++;
    if (session.timer !== undefined) clearTimeout(session.timer);
    session.request?.abort();
    for (const uri of session.handles.keys()) disposeOwnedLib(session, uri);
    session.npmPaths.clear();
}

function beginTypeSession(owner: any): void {
    if (typeSession) endTypeSession(typeSession.owner);
    typeSession = { owner, handles: new Map(), npmPaths: new Set(), generation: 0 };
}

function typeStatus(message: string): void {
    $("#node-ts-module-types-status").text(message);
}

function refreshNpmTypes(libs: any[], force = false): void {
    const session = typeSession;
    if (!session || session.owner !== window.currentNodeInstance || !getTsDefaults()) return;
    const names = RED.settings.functionExternalModules === false ? [] :
        [...new Set<string>(libs.map(lib => lib.module).filter(name =>
            typeof name === "string" && name.length <= 200 &&
            RED.utils.checkModuleAllowed(name, null, installAllowList, installDenyList)))].sort();
    const key = JSON.stringify(names);
    if (!force && session.key === key) return;
    session.key = key;
    const generation = ++session.generation;
    session.request?.abort();
    session.request = undefined;
    clearNpmTypes(session);
    if (!names.length) {
        typeStatus("No configured modules.");
        return;
    }
    typeStatus("Loading local TypeScript declarations...");
    const request = $.ajax({
        url: "node-red-contrib-ts/module-types",
        data: { modules: key },
        dataType: "json",
        timeout: 10000
    });
    session.request = request;
    request.done((bundle: any) => {
        if (typeSession !== session || generation !== session.generation) return;
        session.request = undefined;
        if (!bundle || typeof bundle.files !== "object" || !bundle.files || !Array.isArray(bundle.modules)) {
            typeStatus("Invalid declaration response.");
            return;
        }
        let count = 0;
        let conflicts = 0;
        for (const [file, content] of Object.entries(bundle.files)) {
            if (typeof content !== "string" || !file.startsWith("node_modules/") ||
                /[%?#\\]/.test(file) || file.split("/").some(part => !part || part === "." || part === "..") ||
                !(/\.d\.(?:ts|cts|mts)$/.test(file) || file.endsWith("/package.json"))) continue;
            const uri = "file:///" + file;
            if (updateOwnedLib(session, uri, content)) {
                session.npmPaths.add(uri);
                count++;
            } else {
                conflicts++;
            }
        }
        const unavailable = bundle.modules.filter((item: any) => item.status === "unavailable")
            .map((item: any) => item.module).join(", ");
        const parts = [count + " local declaration/manifest files loaded."];
        if (unavailable) parts.push("Types unavailable: " + unavailable + ". Deploy/install the module and refresh.");
        if (conflicts) parts.push(conflicts + " existing editor libraries kept.");
        typeStatus(parts.join(" "));
    }).fail((_xhr: any, status: string) => {
        if (typeSession !== session || generation !== session.generation || status === "abort") return;
        session.request = undefined;
        typeStatus("Local types could not be loaded. Existing Node-RED types remain available. Use Refresh to retry.");
    });
}

function scheduleModuleTypes(owner: any): void {
    const session = typeSession;
    if (!session || session.owner !== owner) return;
    if (session.timer !== undefined) clearTimeout(session.timer);
    session.timer = setTimeout(() => {
        if (typeSession !== session || window.currentNodeInstance !== owner) return;
        session.timer = undefined;
        const libs = getLibsList();
        const declaration = owner.declareEditor?.getValue() ?? "";
        const editors = [owner.editor, owner.initEditor, owner.finalizeEditor];
        // Keep Node-RED's built-in module support; refresh the TS alias and npm graph.
        owner.editor?.nodered?.refreshModuleLibs(nativeModuleLibs(libs));
        for (const editor of editors) {
            if (editor?.type === "monaco") configMonaco(editor, declaration, libs);
        }
        refreshNpmTypes(libs);
    }, 250);
}


const strictCompilerKeys = [
    "noImplicitAny", "strictNullChecks", "strictPropertyInitialization",
    "noImplicitThis", "strictFunctionTypes", "strictBindCallApply",
    "useUnknownInCatchVariables", "strictBuiltinIteratorReturn", "alwaysStrict",
];
const additionalCompilerKeys = [
    "noImplicitReturns", "noUncheckedIndexedAccess", "exactOptionalPropertyTypes",
    "noUnusedLocals", "noUnusedParameters", "noFallthroughCasesInSwitch",
    "noImplicitOverride",
];
const compilerOverrideKeys = [...strictCompilerKeys, ...additionalCompilerKeys];

function normalizeCompilerOverrides(raw: any): Record<string, boolean> {
    let source: any = raw;
    if (typeof raw === "string") {
        try { source = JSON.parse(raw); } catch { source = {}; }
    }
    const result: Record<string, boolean> = {};
    if (!source || typeof source !== "object" || Array.isArray(source)) return result;
    for (const key of compilerOverrideKeys) {
        if (typeof source[key] === "boolean") result[key] = source[key];
    }
    return result;
}

function readCompilerOverrides(): Record<string, boolean> {
    return normalizeCompilerOverrides($("#node-input-compilerOverrides").val());
}

function effectiveCompilerRule(key: string, strict: boolean, overrides: Record<string, boolean>): boolean {
    return overrides[key] ?? (strictCompilerKeys.includes(key) && strict);
}

function refreshCompilerOverrideControls() {
    const strict = $("#node-input-strictMode").prop("checked") === true;
    const overrides = readCompilerOverrides();
    const nullChecks = effectiveCompilerRule("strictNullChecks", strict, overrides);
    for (const key of compilerOverrideKeys) {
        const select = $("#ts-compiler-option-" + key);
        const inherited = strictCompilerKeys.includes(key) && strict;
        select.find("option[value='inherit']").text("Inherit (" + (inherited ? "ON" : "OFF") + ")");
        select.val(overrides[key] === undefined ? "inherit" : String(overrides[key]));
        const blocked = !nullChecks && (key === "strictPropertyInitialization" || key === "exactOptionalPropertyTypes");
        select.prop("disabled", blocked);
        select.attr("title", blocked ? "Requires strictNullChecks; the effective rule is OFF." : "");
        $("#ts-compiler-note-" + key).text(blocked ? "Requires strictNullChecks (effective OFF)" : "");
    }
}

function prepareCompilerOverrides(owner: any) {
    const hidden = $("#node-input-compilerOverrides");
    hidden.val(JSON.stringify(normalizeCompilerOverrides(owner.compilerOverrides)));
    const container = $("#ts-compiler-overrides").empty();
    for (const group of [
        { title: "Strict Mode rules", keys: strictCompilerKeys },
        { title: "Additional rules", keys: additionalCompilerKeys },
    ]) {
        $("<div>").css({ fontWeight: "bold", margin: "8px 0" }).text(group.title).appendTo(container);
        for (const key of group.keys) {
            const row = $("<div>").css({ display: "flex", alignItems: "center", gap: "8px", marginBottom: "5px", flexWrap: "wrap" }).appendTo(container);
            $("<label>").attr("for", "ts-compiler-option-" + key).css({ flex: "1 1 200px", margin: 0 }).text(key).appendTo(row);
            const select = $("<select>").attr("id", "ts-compiler-option-" + key).css({ width: "145px", margin: 0 }).appendTo(row);
            for (const option of [{value:"inherit",label:"Inherit"}, {value:"true",label:"Enabled"}, {value:"false",label:"Disabled"}]) {
                $("<option>").val(option.value).text(option.label).appendTo(select);
            }
            $("<small>").attr("id", "ts-compiler-note-" + key).css({ flex: "1 1 100%" }).appendTo(row);
            select.on("change", function () {
                const overrides = readCompilerOverrides();
                const value = select.val();
                if (value === "inherit") delete overrides[key];
                else if (value === "true" || value === "false") overrides[key] = value === "true";
                hidden.val(JSON.stringify(normalizeCompilerOverrides(overrides)));
                refreshCompilerOverrideControls();
                applyTsCompilerOptions();
            });
        }
    }
    $("#ts-compiler-reset").on("click", function () {
        hidden.val("{}");
        refreshCompilerOverrideControls();
        applyTsCompilerOptions();
    });
    $("#node-input-strictMode").on("change", function () {
        refreshCompilerOverrideControls();
        applyTsCompilerOptions();
    });
    refreshCompilerOverrideControls();
}

function readLintContext(owner: any) {
    let libs = owner.libs ?? [];
    try { libs = getLibsList(); } catch { /* Module list is not ready yet. */ }
    return { libs, declare: owner.declareEditor?.getValue() ?? owner.declare ?? "",
        strict: $("#node-input-strictMode").prop("checked") === true, overrides: readCompilerOverrides() };
}

function applyTsCompilerOptions() {
    const monaco = window.monaco;
    const tsLanguage = monaco?.typescript ?? monaco?.languages?.typescript;
    const tsConfig = tsLanguage?.typescriptDefaults;
    if (!tsConfig || !window.currentNodeInstance) return;

    const strictMode = $("#node-input-strictMode").prop("checked") === true;
    const overrides = readCompilerOverrides();
    const nullChecks = effectiveCompilerRule("strictNullChecks", strictMode, overrides);
    const implicitAny = effectiveCompilerRule("noImplicitAny", strictMode, overrides);
    const currentOptions = tsConfig.getCompilerOptions();
    if (previousTsCompilerOptions === null) {
        previousTsCompilerOptions = { ...currentOptions };
    }
    const options = {
        target: tsLanguage.ScriptTarget?.ES2022 ?? 9,
        module: tsLanguage.ModuleKind?.NodeNext ?? 199,
        moduleResolution: tsLanguage.ModuleResolutionKind?.NodeNext ?? 99,
        types: ["node"],
        allowJs: true,
        allowNonTsExtensions: true,
        lib: ["ES2022", "ES2022.String", "ES2022.Array", "ES2022.Object"],
        skipLibCheck: true,
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
        strict: strictMode,
        ...(strictMode ? {} : {
            noImplicitAny: false,
            strictNullChecks: false,
            strictPropertyInitialization: false,
            noImplicitThis: false,
        }),
        ...(!strictMode && !implicitAny ? { suppressImplicitAnyIndexErrors: true } : {}),
        noImplicitReturns: false,
        ...overrides,
        // Both options require strictNullChecks. Preserve the stored choice,
        // but do not pass an invalid combination to the compiler.
        ...(!nullChecks ? {
            strictPropertyInitialization: false,
            exactOptionalPropertyTypes: false,
        } : {}),
    };
    if (JSON.stringify(currentOptions) !== JSON.stringify(options)) {
        tsConfig.setCompilerOptions(options);
    }
    refreshLintContext(window.currentNodeInstance);
}

function restoreTsCompilerOptions(owner: any) {
    if (window.currentNodeInstance !== owner) return;
    endTypeSession(owner);
    window.currentNodeInstance = undefined;
    const previous = previousTsCompilerOptions;
    previousTsCompilerOptions = null;
    const monaco = window.monaco;
    const tsLanguage = monaco?.typescript ?? monaco?.languages?.typescript;
    if (previous !== null && tsLanguage?.typescriptDefaults) {
        tsLanguage.typescriptDefaults.setCompilerOptions(previous);
    }
}

function configMonaco(editor: any, customDeclare: any, nodeLibs?: any[]) {
    const monaco = window.monaco || throwRequired("monaco");
    const tsLanguage = (monaco.typescript ?? monaco.languages?.typescript) || throwRequired("tsLanguage");
    const tsEditor = editor || throwRequired("tsEditor");
    const tsConfig = tsLanguage.typescriptDefaults || throwRequired("tsConfig");
    const jsConfig = tsLanguage.javascriptDefaults || throwRequired("jsConfig");

    // Add ExtraLibs From JS loaded by extraLibs options in RED.editor.createEditor function
    // in node-red-master/packages/node_modules/@node-red/editor-client/src/js/ui/editors/code-editors/monaco.js)
    const extraLibs = jsConfig.getExtraLibs();
    const session = typeSession;
    if (!session) return;
    Object.entries(extraLibs).forEach(([uri, lib]: any) => {
        // The native alias declaration is generated asynchronously and can be stale.
        // Our own aliases below already cover the configured modules.
        if (uri === "file://types/extraModuleLibs/index.d.ts") return;
        if (lib && typeof lib.content === "string") {
            updateOwnedLib(session, uri, lib.content);
        }
    });

    // Generate module declarations based on node's lib list
    const generateModuleDeclarations = (libs?: any[]): string => {
        if (!libs || libs.length === 0) return '';
        
        return libs.filter(lib => typeof lib.var === 'string' && /^[$A-Z_a-z][$\w]*$/.test(lib.var) && typeof lib.module === 'string')
            .map(lib => `declare const ${lib.var}: typeof import(${JSON.stringify(lib.module)});`).join('\n');
    };

    // Add Node-RED global types
    const nodeRedTypes = `
/// <reference lib="es2022" />
/// <reference lib="dom" />
/// <reference types="node" />

declare const require: NodeRequire;

${generateModuleDeclarations(nodeLibs)}

declare const RED: {
    util: {
        getSetting: (node: any, key: string) => any;
    };
};
declare const context: {
    get: (key: string, store?: string) => any;
    set: (key: string, value: any, store?: string) => void;
    flow: any;
    global: any;
};
declare const flow: {
    get: <T = any>(key: string) => T;
    set: (key: string, value: any) => void;
};
declare const global: any;
declare const env: {
    get: (key: string) => any;
};
`;

    updateOwnedLib(session, "file:///node-red-types.d.ts", nodeRedTypes);
    updateOwnedLib(session, customDelarePath, customDeclare ?? '');
    refreshNpmTypes(nodeLibs ?? []);

    // Only configure once per session
    if (!window.tsConfigured) {
        tsConfig.setDiagnosticsOptions({
            noSemanticValidation: false,
            noSyntaxValidation: false,
            noSuggestionDiagnostics: false,
            diagnosticCodesToIgnore: [
                2451, // Cannot redeclare block-scoped variable 'msg'.
                1309, // Node bodies execute inside async functions, even when Monaco models them as CommonJS.
                1375, // 'await' expressions are only allowed at the top level of a file when that file is a module
                1378, // Top-level 'await' expressions are only allowed when the 'module' option is set to 'es2022'
                1108, // A 'return' statement can only be used within a function body
                // Removed 2339 to allow property errors to show
            ],
        });

        window.tsConfigured = true;
    }

    applyTsCompilerOptions();

    // Configure individual editor model
    const tsModel = tsEditor.getModel();
    if (tsModel) {
        if (
            !tsModel.uri.path.endsWith(".ts") ||
            tsModel.getLanguageId() !== "typescript"
        ) {
            // Generate unique URI for this editor
            const uniqueId = tsEditor.getId
                ? tsEditor.getId()
                : Math.random().toString(36).substr(2, 9);
            const tsUri = monaco.Uri.parse(`file:///ts-${uniqueId}.ts`);

            // Check if model already exists with this URI
            let existingModel = monaco.editor.getModel(tsUri);
            if (existingModel) {
                tsEditor.setModel(existingModel);
            } else {
                const newModel = monaco.editor.createModel(
                    tsModel.getValue(),
                    "typescript",
                    tsUri,
                );
                tsEditor.setModel(newModel);
            }
        } else {
            // Force language to typescript if not already set
            if (tsModel.getLanguageId() !== "typescript") {
                monaco.editor.setModelLanguage(tsModel, "typescript");
            }
        }
    } else {
        console.warn("[TS] configMonaco no model found on editor");
    }
}

function onTsEditorReady(editor: any) {
    if (!window.currentNodeInstance) return;
    if (editor.type === "monaco") {
        if (!editor.getModel()) return;

        // Get current declarations from the node instance
        let customDeclare = null;
        if (
            window.currentNodeInstance &&
            window.currentNodeInstance.declareEditor
        ) {
            customDeclare = window.currentNodeInstance.declareEditor.getValue();
        }

        try {
            // Get current node's libs for dynamic module declarations
            const nodeLibs = window.currentNodeInstance ? getLibsList() : [];
            configMonaco(editor, customDeclare, nodeLibs);

            // Verify configuration
            const model = editor.getModel();
            if (!model) {
                console.warn(
                    "[TS] configTsEditor verification failed - no model found",
                );
            }
        } catch (error) {
            console.error(
                "[TS] configTsEditor Monaco configuration error:",
                error,
            );
        }
    } else {
        console.warn(
            "[TS] configTsEditor editor type is not Monaco:",
            editor.type,
        );
    }
}

// Node-RED 5.0.9's native loader requests types/other/<name>.d.ts for
// unknown modules. npm packages use our local endpoint instead. Retain the
// native bundled declarations and normalize node: aliases only for that loader.
const nativeModuleNames = new Set([
    "assert", "assert/strict", "async_hooks", "buffer", "buffer.buffer",
    "child_process", "cluster", "console", "crypto", "dgram", "diagnostics_channel.d",
    "dns", "dns/promises", "domain", "events", "fs", "fs/promises", "globals",
    "globals.typedarray", "http", "http2", "https", "module", "net", "os", "path",
    "perf_hooks", "process", "querystring", "readline", "stream", "stream/consumers",
    "stream/promises", "stream/web", "string_decoder", "test", "timers",
    "timers/promises", "tls", "trace_events", "tty", "url", "util", "v8",
    "vm", "wasi", "worker_threads", "zlib", "node-red", "node-red-util", "node-red-func"
]);

function nativeModuleLibs(libs: any[] | undefined): any[] {
    return (libs ?? []).filter(lib => typeof lib.module === "string")
        .map(lib => ({ ...lib, module: lib.module.replace(/^node:/, "") }))
        .filter(lib => nativeModuleNames.has(lib.module));
}

function configTsEditor(options: any, that: any) {
    const session = typeSession;
    const tsOptions = {
        ...options,
        extraLibs: nativeModuleLibs(options.extraLibs),
        mode: "ace/mode/typescript",
        language: "typescript",
        globals: {
            msg: true,
            node: true,
            context: true,
            RED: true,
            flow: true,
            global: true,
            env: true,
            console: true,
            Buffer: true,
            process: true,
            fetch: true,
            setTimeout: true,
            clearTimeout: true,
            setInterval: true,
            clearInterval: true,
        },
        onready: (editor: any) => {
            if (session && typeSession === session) {
                onTsEditorReady(editor);
                attachLintEditor(that, editor, options.stateId);
            }
        },
    };
    return tsOptions;
}

function setEditor(editor: any) {
    if (editor.type === "monaco") {
        // Ignore delayed callbacks from an editor session that has already closed.
        const session = typeSession;
        setTimeout(() => {
            if (session && typeSession === session) {
                onTsEditorReady(editor);
                attachLintEditor(session.owner, editor, editor.__stateId);
            }
        }, 100);
    } else {
        console.warn("[TS] setEditor unknown editor type:", editor.type);
    }
}

function resetDeclare(that: any) {
    that.declareEditor.setValue('');
}

const firstLower = (v: string) => v ? v[0].toLowerCase() + v.substring(1) : v;
const firstUpper = (v: string) => v ? v[0].toUpperCase() + v.substring(1) : v;
const getModuleVarName = (v: string) => {
    v = String(v).replace('node:', '');
    if (v === 'fs/promises') return 'fs';
    return firstLower(v.split(/[\W_]+/).map(firstUpper).join(''));
}

var invalidModuleVNames = [
    "msg",
    "node",
    "RED",
    "__global",
    "require",
    "context",
    "flow",
    "global",
    "env",
    "setTimeout",
    "clearTimeout",
    "setInterval",
    "clearInterval",
    "console",
    "Buffer",
    "URL",
    "URLSearchParams",
    "fetch",
];

// Simplification : on log juste les erreurs de modules manquants dans la console
RED.events.on("runtime-state", function (event) {
    if (event.error === "missing-modules") {
        event.modules.forEach(function (m) {
            console.error("[TS] Missing module:", m.module, "-", m.error);
        });
    }
});

var installAllowList = ["*"];
var installDenyList = [];

var settingsAllowList = RED.settings.get("externalModules.modules.allowList");
var settingsDenyList = RED.settings.get("externalModules.modules.denyList");
if (settingsAllowList || settingsDenyList) {
    installAllowList = settingsAllowList;
    installDenyList = settingsDenyList;
}
installAllowList = RED.utils.parseModuleList(installAllowList);
installDenyList = RED.utils.parseModuleList(installDenyList);

function getStandardModules(): string[] {
    return [
        "fs/promises",
        "path",
        "os",
        "crypto",
        "process",
        "child_process",
        "zlib",
        // "express",
        // "axios",
        // "lodash",
        // "moment",
        // "uuid",
    ];
}

function prepareLibraryConfig(node: any) {
    $(".node-input-libs-row").show();
    
    // Utilise simplement la liste des modules standards
    const availableModules = getStandardModules();
    
    var typedModules = availableModules.map(name => {
        return {
            icon: "fa fa-cube",
            value: name,
            label: name,
            hasValue: false,
        };
    });
    typedModules.push({
        value: "_custom_",
        label: RED._("editor:subflow.licenseOther"),
        icon: "red/images/typedInput/az.svg",
        hasValue: true,
    });

    var libList = $("#node-input-libs-container").css("min-height", "100px")
        .css("min-width", "450px").editableList({
            header: $(
                '<div><div data-i18n="node-red:function.require.moduleName"></div><div data-i18n="node-red:function.require.importAs"></div></div>',
            ),
            addItem: function (container: any, _i: any, opt: any) {
                var parent = container.parent();
                var row0 = $("<div/>").addClass("node-libs-entry").appendTo(
                    container,
                );
                var fmoduleSpan = $("<span>").appendTo(row0);
                var fmodule = $("<input/>", {
                    class: "node-input-libs-val",
                    placeholder: tr("function.require.module"),
                    type: "text",
                }).css({}).appendTo(fmoduleSpan).typedInput({
                    types: typedModules as any,
                    default: availableModules.includes(opt.module) ? opt.module : "_custom_",
                }) as any;
                if (!availableModules.includes(opt.module)) {
                    fmodule.typedInput("value", opt.module);
                }
                var moduleWarning = $(
                    '<span style="position: absolute;right:2px;top:7px; display:inline-block; width: 16px;"><i class="fa fa-warning"></i></span>',
                ).appendTo(fmoduleSpan);
                RED.popover.tooltip(moduleWarning.find("i"), function () {
                    var val = fmodule.typedInput("type");
                    if (val === "_custom_") {
                        val = fmodule.val();
                    }
                    if (
                        !RED.utils.checkModuleAllowed(
                            val,
                            null,
                            installAllowList,
                            installDenyList,
                        )
                    ) {
                        return tr("function.error.moduleNotAllowed", {
                            module: val,
                        });
                    } else {
                        return "Module may not be installed. Check console for errors.";
                    }
                });

                var fvarSpan = $("<span>").appendTo(row0);

                var fvar = $("<input/>", {
                    class: "node-input-libs-var red-ui-font-code",
                    placeholder: tr("function.require.var"),
                    type: "text",
                }).css({}).appendTo(fvarSpan).val(opt.var) as any;
                var vnameWarning = $(
                    '<span style="position: absolute; right:2px;top:7px;display:inline-block; width: 16px;"><i class="fa fa-warning"></i></span>',
                ).appendTo(fvarSpan);
                RED.popover.tooltip(vnameWarning.find("i"), function () {
                    var val = fvar.val() as string;
                    if (invalidModuleVNames.indexOf(val) !== -1) {
                        return tr("function.error.moduleNameReserved", {
                            name: val,
                        });
                    } else {
                        return tr("function.error.moduleNameError", {
                            name: val,
                        });
                    }
                });

                fvar.on("change keyup paste", function (this: any, e: any) {
                    var v = ($(this).val() as string || "").trim();
                    if (
                        v === "" || / /.test(v) ||
                        invalidModuleVNames.indexOf(v) !== -1
                    ) {
                        fvar.addClass("input-error");
                        vnameWarning.addClass("input-error");
                    } else {
                        fvar.removeClass("input-error");
                        vnameWarning.removeClass("input-error");
                    }
                });

                fmodule.on("change keyup paste", function (this: any, e: any) {
                    var val = $(this).typedInput("type");

                    if (val === "_custom_") {
                        val = $(this).val();
                    }
                    
                    var varName = getModuleVarName(val);
                    
                    fvar.val(varName);
                    fvar.trigger("change");

                    if (
                        RED.utils.checkModuleAllowed(
                            val as string,
                            null,
                            installAllowList as any,
                            installDenyList as any,
                        )
                    ) {
                        fmodule.removeClass("input-error");
                        moduleWarning.removeClass("input-error");
                    } else {
                        fmodule.addClass("input-error");
                        moduleWarning.addClass("input-error");
                    }
                });
                if (
                    RED.utils.checkModuleAllowed(
                        opt.module as string,
                        null,
                        installAllowList as any,
                        installDenyList as any,
                    )
                ) {
                    fmodule.removeClass("input-error");
                    moduleWarning.removeClass("input-error");
                } else {
                    fmodule.addClass("input-error");
                    moduleWarning.addClass("input-error");
                }
                if (opt.var) {
                    fvar.trigger("change");
                }
                fvar.on("change input", () => scheduleModuleTypes(node));
                fmodule.on("change input", () => scheduleModuleTypes(node));
                scheduleModuleTypes(node);
            },
            removeItem: () => scheduleModuleTypes(node),
            removable: true,
        });

    var libs = node.libs || [];
    for (var i = 0, l = libs.length; i < l; i++) {
        libList.editableList("addItem", libs[i]);
    }
}

function getLibsList() {
    var _libs = [];
    if (RED.settings.functionExternalModules !== false) {
        var libs = $("#node-input-libs-container").editableList("items");
        libs.each(function (i) {
            var item = $(this);
            var v = item.find(".node-input-libs-var").val() as string;
            var n = item.find(".node-input-libs-val").typedInput("type");
            if (n === "_custom_") {
                n = item.find(".node-input-libs-val").val() as string;
            }
            if (
                (!v || (v === "")) ||
                (!n || (n === ""))
            ) {
                return;
            }
            (_libs as any).push({
                var: v,
                module: n as string,
            });
        });
    }
    return _libs;
}

function removeExtraLib(filePath: string) {
    if (typeSession) disposeOwnedLib(typeSession, filePath);
}

RED.nodes.registerType("typescript", {
    color: "#61adff",
    category: "function",
    paletteLabel: "typescript",
    defaults: {
        name: { value: "_DEFAULT_" },
        func: { value: "\nreturn msg;" },
        outputs: { value: 1 },
        timeout: { value: RED.settings.functionTimeout || 0 },
        useVm: { value: false },
        strictMode: { value: false },
        compilerOverrides: { value: "{}" },
        lintEnabled: { value: false },
        lintShowIcons: { value: true },
        lintRules: { value: "{}" },
        updated: { value: 0 },
        declare: { value: "" },
        noerr: {
            value: 0,
            required: true,
            validate: function (v: any, opt: any) {
                if (!v) {
                    return true;
                }
                return tr("function.error.invalid-js");
            },
        },
        initialize: { value: "" },
        finalize: { value: "" },
        libs: {
            value: [],
            validate: function (v: any, opt: any) {
                if (!v) return true;
                for (var i = 0, l = v.length; i < l; i++) {
                    var m = v[i];
                    if (
                        !RED.utils.checkModuleAllowed(
                            m.module,
                            null,
                            installAllowList,
                            installDenyList,
                        )
                    ) {
                        return tr("function.error.moduleNotAllowed", {
                            module: m.module,
                        });
                    }
                    if (m.var === "" || / /.test(m.var)) {
                        return tr("function.error.moduleNameError", {
                            name: m.var,
                        });
                    }
                    // Simplification : plus de validation des modules manquants ici
                    // Les erreurs sont loggées dans la console via runtime-state
                    if (invalidModuleVNames.indexOf(m.var) !== -1) {
                        return tr("function.error.moduleNameError", {
                            name: m.var,
                        });
                    }
                }
                return true;
            },
        },
    },
    inputs: 1,
    outputs: 1,
    icon: "typescript.svg",
    label: getLabel,
    labelStyle: function (this: any) {
        return this.name ? "node_label_italic" : "";
    },
    oneditprepare: function (this: any) {
        var that = this;
        window.currentNodeInstance = this;
        beginTypeSession(this);
        $("#node-input-strictMode").prop("checked", this.strictMode === true);
        prepareCompilerOverrides(this);
        prepareLintSession(this, () => readLintContext(that));

        var tabs = RED.tabs.create({
            id: "func-tabs",
            onchange: function (tab: any) {
                $("#func-tabs-content").children().hide();
                $("#" + tab.id).show();
                let editor = $("#" + tab.id).find(".monaco-editor").first();
                if (editor.length) {
                    if (that.editor.nodered && that.editor.type == "monaco") {
                        that.editor.nodered.refreshModuleLibs(nativeModuleLibs(getLibsList()));
                        
                        // Also refresh TypeScript configuration for all editors
                        try {
                            const customDeclare = that.declareEditor ? that.declareEditor.getValue() : null;
                            const nodeLibs = getLibsList();
                            
                            // Refresh all Monaco editors
                            [that.editor, that.initEditor, that.finalizeEditor].forEach(editor => {
                                if (editor && editor.type === "monaco") {
                                    configMonaco(editor, customDeclare, nodeLibs);
                                }
                            });
                        } catch (error) {
                            console.warn("[TS] Failed to refresh Monaco TypeScript on tab change:", error);
                        }
                    }
                    RED.tray.resize();
                    //auto focus editor on tab switch
                    if (that.initEditor.getDomNode() == editor[0]) {
                        that.initEditor.focus();
                    } else if (that.editor.getDomNode() == editor[0]) {
                        that.editor.focus();
                    } else if (that.finalizeEditor.getDomNode() == editor[0]) {
                        that.finalizeEditor.focus();
                    } else if (that.declareEditor.getDomNode() === editor[0]) {
                        console.debug('hack declare editor error')
                        removeExtraLib(customDelarePath)
                    }
                }
            },
        });
        tabs.addTab({
            id: "func-tab-config",
            iconClass: "fa fa-cog",
            label: tr("function.label.setup"),
        });

        tabs.addTab({
            id: "func-tab-init",
            label: tr("function.label.initialize"),
        });
        tabs.addTab({
            id: "func-tab-body",
            label: tr("function.label.function"),
        });
        tabs.addTab({
            id: "func-tab-finalize",
            label: tr("function.label.finalize"),
        });

        tabs.activateTab("func-tab-body");

        ($("#node-input-outputs") as any).spinner({
            min: 0,
            max: 500,
            change: function (this: any, _event: any, _ui: any) {
                var value = parseInt(this.value);
                value = isNaN(value) ? 1 : value;
                value = Math.max(
                    value,
                    parseInt($(this).attr("aria-valuemin") || "0"),
                );
                value = Math.min(
                    value,
                    parseInt($(this).attr("aria-valuemax") || "500"),
                );
                if (value !== this.value) {
                    ($(this) as any).spinner("value", value);
                }
            },
        });

        // 4294967 is max in node.js timeout.
        ($("#node-input-timeout") as any).spinner({
            min: 0,
            max: 4294967,
            change: function (this: any, event: any, ui: any) {
                var value = this.value;
                if (value == "") {
                    value = 0;
                } else {
                    value = parseInt(value);
                }
                value = isNaN(value) ? 1 : value;
                value = Math.max(
                    value,
                    parseInt($(this).attr("aria-valuemin") || "0"),
                );
                value = Math.min(
                    value,
                    parseInt($(this).attr("aria-valuemax") || "4294967"),
                );
                if (value !== this.value) {
                    ($(this) as any).spinner("value", value);
                }
            },
        });

        var buildEditor = function (
            id: any,
            stateId: any,
            _focus: any,
            value: any,
            defaultValue: any,
            extraLibs: any,
            offset: any,
        ) {
            var editor = RED.editor.createEditor(configTsEditor({
                id: id,
                value: value || defaultValue || "",
                stateId: stateId,
                focus: true,
                extraLibs: extraLibs,
            }, that));
            if (defaultValue && value === "") {
                editor.moveCursorTo(
                    defaultValue.split("\n").length + offset,
                    0,
                );
            }
            editor.__stateId = stateId;
            setEditor(editor);
            return editor;
        };
        this.initEditor = buildEditor(
            "node-input-init-editor",
            this.id + "/" + "initEditor",
            false,
            $("#node-input-initialize").val(),
            tr("function.text.initialize"),
            undefined,
            0,
        );
        this.editor = buildEditor(
            "node-input-func-editor",
            this.id + "/" + "editor",
            true,
            $("#node-input-func").val(),
            undefined,
            that.libs || [],
            -1,
        );
        this.finalizeEditor = buildEditor(
            "node-input-finalize-editor",
            this.id + "/" + "finalizeEditor",
            false,
            $("#node-input-finalize").val(),
            tr("function.text.finalize"),
            undefined,
            0,
        );
        this.declareEditor = buildEditor(
            "node-input-declare-editor",
            this.id + "/" + "declareEditor",
            false,
            this.declare,
            undefined,
            undefined,
            0,
        );

        RED.library.create({
            url: "functions", // where to get the data from
            type: "function", // the type of object the library is for
            editor: this.editor, // the field name the main text body goes to
            mode: "ace/mode/nrjavascript",
            fields: [
                "name",
                "outputs",
                "timeout",
                {
                    name: "initialize",
                    get: function () {
                        return that.initEditor.getValue();
                    },
                    set: function (v) {
                        that.initEditor.setValue(
                            v || tr("function.text.initialize"),
                            -1,
                        );
                    },
                },
                {
                    name: "finalize",
                    get: function () {
                        return that.finalizeEditor.getValue();
                    },
                    set: function (v) {
                        that.finalizeEditor.setValue(
                            v || tr("function.text.finalize"),
                            -1,
                        );
                    },
                },
                {
                    name: "info",
                    get: function () {
                        return that.infoEditor.getValue();
                    },
                    set: function (v) {
                        that.infoEditor.setValue(v || "", -1);
                    },
                },
            ],
            ext: "js",
        });

        var expandButtonClickHandler = function (editor) {
            return function (e) {
                e.preventDefault();
                var value = editor.getValue();
                editor.saveView(
                    `inside function-expandButtonClickHandler ${editor.__stateId}`,
                );
                var extraLibs = getLibsList();
                RED.editor.editJavaScript(configTsEditor({
                    value: value,
                    width: "Infinity",
                    stateId: editor.__stateId,
                    focus: true,
                    cancel: function () {
                        setTimeout(function () {
                            editor.focus();
                        }, 250);
                    },
                    complete: function (v, _cursor) {
                        editor.setValue(v, -1);
                        setTimeout(function () {
                            editor.restoreView();
                            editor.focus();
                        }, 250);
                    },
                    extraLibs: extraLibs,
                }, that));
            };
        };
        $("#node-init-expand-js").on(
            "click",
            expandButtonClickHandler(this.initEditor),
        );
        $("#node-function-expand-js").on(
            "click",
            expandButtonClickHandler(this.editor),
        );
        $("#node-finalize-expand-js").on(
            "click",
            expandButtonClickHandler(this.finalizeEditor),
        );
        $("#node-declare-expand-js").on(
            "click",
            expandButtonClickHandler(this.declareEditor),
        );

        RED.popover.tooltip(
            $("#node-init-expand-js"),
            tr("common.label.expand"),
        );
        RED.popover.tooltip(
            $("#node-function-expand-js"),
            tr("common.label.expand"),
        );
        RED.popover.tooltip(
            $("#node-finalize-expand-js"),
            tr("common.label.expand"),
        );
        RED.popover.tooltip(
            $("#node-declare-expand-js"),
            tr("common.label.expand"),
        );
        RED.popover.tooltip($("#node-reset-declare"), "Reset declare types");

        // Auto-detect button handler
        $("#node-reset-declare").on("click", function () {
            resetDeclare(that);
        });

        if (RED.settings.functionExternalModules !== false) {
            prepareLibraryConfig(that);
            $("#node-ts-module-types-refresh").on("click", (event: any) => {
                event.preventDefault();
                refreshNpmTypes(getLibsList(), true);
                refreshLintContext(that, true);
            });
            scheduleModuleTypes(that);

            // Add default modules button logic
            $("#node-add-default-modules").on("click", function () {
                var libList = $("#node-input-libs-container");
                getStandardModules().forEach((name) => {
                    libList.editableList("addItem", {
                        var: getModuleVarName(name),
                        module: name
                    });
                });
            });
        }
    },
    oneditsave: function (this: any) {
        var node = this;
        // Lint is advisory: clear its independent markers before collecting
        // TypeScript annotations for the existing flow validation.
        endLintSession(node);
        var noerr = 0;
        $("#node-input-noerr").val(0);

        // Transfer old script property to func for backward compatibility
        if (this.script && !this.func) {
            this.func = this.script;
            delete this.script;
        }

        // Update timestamp to invalidate compilation cache
        $("#node-input-updated").val(Date.now());

        var disposeEditor = function (
            editorName: string,
            targetName: string,
            defaultValue?: string,
        ) {
            var editor = node[editorName];
            console.debug('hack validate error')
            if (editorName !== 'declareEditor') {
                var annot = editor.getSession().getAnnotations();
                for (var k = 0; k < annot.length; k++) {
                    if (annot[k].type === "error") {
                        noerr += annot.length;
                        break;
                    }
                }
            }
            var val = editor.getValue();
            if (defaultValue) {
                if (val.trim() == defaultValue.trim()) {
                    val = "";
                }
            }
            editor.destroy();
            delete node[editorName];
            $("#" + targetName).val(val);
        };
        disposeEditor("editor", "node-input-func");
        disposeEditor(
            "initEditor",
            "node-input-initialize",
            tr("function.text.initialize"),
        );
        disposeEditor(
            "finalizeEditor",
            "node-input-finalize",
            tr("function.text.finalize"),
        );
        disposeEditor("declareEditor", "node-input-declare");

        $("#node-input-noerr").val(noerr);
        this.noerr = noerr;
        node.libs = getLibsList();
        restoreTsCompilerOptions(node);
    },
    oneditcancel: function (this: any) {
        var node = this;
        endLintSession(node);

        node.editor.destroy();
        delete node.editor;

        node.initEditor.destroy();
        delete node.initEditor;

        node.finalizeEditor.destroy();
        delete node.finalizeEditor;

        node.declareEditor.destroy();
        delete node.declareEditor;
        restoreTsCompilerOptions(node);
    },
    oneditresize: function (this: any, size: any) {
        var rows = $("#dialog-form>div:not(.node-text-editor-row)");
        var height = $("#dialog-form").height() || 0;
        for (var i = 0; i < rows.length; i++) {
            height -= $(rows[i]).outerHeight(true) || 0;
        }
        var editorRow = $("#dialog-form>div.node-text-editor-row");
        height -= parseInt(editorRow.css("marginTop") || "0") +
            parseInt(editorRow.css("marginBottom") || "0");
        $("#dialog-form .node-text-editor").css("height", height + "px");

        var sizeHeight = size.height || 0;
        $("#node-input-init-editor").css("height", (sizeHeight - 75) + "px");
        $("#node-input-func-editor").css("height", (sizeHeight - 75) + "px");
        $("#node-input-finalize-editor").css(
            "height",
            (sizeHeight - 75) + "px",
        );

        this.initEditor.resize();
        this.editor.resize();
        this.finalizeEditor.resize();

        if (this.declareEditor) {
            this.declareEditor.resize();
        }

        $("#node-input-libs-container").css(
            "height",
            (sizeHeight - 330) + "px",
        );
    },
    onadd: function (this: any) {
        if (this.name === "_DEFAULT_") {
            this.name = "";
            RED.actions.invoke("core:generate-node-names", this, {
                generateHistory: false,
            });
        }
    },
});
