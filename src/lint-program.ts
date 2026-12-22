import * as fs from "node:fs";
import * as path from "node:path";
import ts from "typescript";
import { getLintModuleTypes, getLintNodeTypes, isModuleName } from "./module-types";
import { EMPTY_LINT_CONTEXT, LINT_COMPILER_KEYS, LINT_MAX_SOURCE_LENGTH, LintContext } from "./lint-rules";

// The virtual root is never created on disk. The ESLint filename must match
// the TypeScript Program's filename exactly (parserOptions.programs).
export const LINT_FILE = path.join(__dirname, "__node_red_virtual__", "body.cts");
const ROOT = path.dirname(LINT_FILE);
const STD = path.join(ROOT, "__typescript_libs__");
const key = (file: string) => path.resolve(file);
const reserved = new Set(["msg", "node", "RED", "context", "flow", "global", "env", "require", "process", "console", "Buffer", "undefined", "null", "true", "false", "__node_red_lint__"]);

export function validateLintContext(value: unknown): value is LintContext | undefined {
    if (value === undefined) return true;
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const c = value as LintContext;
    return typeof c.strict === "boolean" && typeof c.declare === "string" &&
        Buffer.byteLength(c.declare, "utf8") <= LINT_MAX_SOURCE_LENGTH &&
        !!c.overrides && typeof c.overrides === "object" && !Array.isArray(c.overrides) &&
        Object.entries(c.overrides).every(([k, v]) => (LINT_COMPILER_KEYS as readonly string[]).includes(k) && typeof v === "boolean") &&
        Array.isArray(c.libs) && c.libs.length <= 16 && c.libs.every(lib => lib && typeof lib === "object" &&
            typeof lib.var === "string" && lib.var.length <= 100 && /^[$A-Z_a-z][$\w]*$/.test(lib.var) && !reserved.has(lib.var) && isModuleName(lib.module)) &&
        new Set(c.libs.map(lib => lib.var)).size === c.libs.length;
}

// Only these fixed Node-RED-shaped globals are provided. This is intentionally
// not a complete replacement for the editor's native node-red declarations.
const globals = `
interface NodeRedLintMessage { [name: string]: any; }
interface NodeRedLintNode {
    id: string; name: string; outputCount: number; packageVersion: string; buildDate: string;
    log(...args: any[]): void; warn(...args: any[]): void; error(...args: any[]): void;
    debug(...args: any[]): void; trace(...args: any[]): void; status(...args: any[]): void;
    send(msg: any): void; done(err?: any): void; on(...args: any[]): any;
}
declare const node: NodeRedLintNode;
declare const RED: { util: { getSetting(node: any, key: string): any } };
declare const context: { get(key: string, store?: string): any; set(key: string, value: any, store?: string): void; flow: any; global: any };
declare const flow: { get<T = any>(key: string): T; set(key: string, value: any): void };
declare const env: { get(key: string): any };
`;

export function lintWrappedSource(code: string, kind: string): string {
    const params = kind === "function" ? "msg: NodeRedLintMessage, node: NodeRedLintNode" : "";
    return `async function __node_red_lint__(${params}) {\n${code}\n}\n`;
}

export function makeLintProgram(wrapped: string, raw: LintContext | undefined, settings: any): { program: ts.Program; unavailable: string[] } {
    const context = raw ?? EMPTY_LINT_CONTEXT;
    const files = new Map<string, string>();
    const directories = new Set<string>();
    function add(file: string, content: string): void {
        const name = key(file);
        files.set(name, content);
        let parent = path.dirname(name);
        while (!directories.has(parent)) {
            directories.add(parent);
            const next = path.dirname(parent);
            if (next === parent) break;
            parent = next;
        }
    }
    // Trusted TypeScript package libs only, selected by a fixed basename pattern.
    const tsLibDir = path.dirname(require.resolve("typescript"));
    for (const name of fs.readdirSync(tsLibDir)) {
        if (/^lib\.[a-z0-9.]+\.d\.ts$/.test(name)) add(path.join(STD, name), fs.readFileSync(path.join(tsLibDir, name), "utf8"));
    }
    const unavailable: string[] = [];
    function addBundle(bundle: ReturnType<typeof getLintModuleTypes>) {
        for (const [file, text] of Object.entries(bundle.files)) { const name = path.join(ROOT, file); if (!files.has(key(name))) add(name, text); }
        for (const item of bundle.modules) if (item.status === "unavailable") unavailable.push(item.module);
    }
    try { addBundle(getLintNodeTypes()); } catch { unavailable.push("Node.js declarations"); }
    const names = [...new Set(context.libs.map(lib => lib.module))];
    try { addBundle(getLintModuleTypes(settings, names)); }
    catch { unavailable.push(...names); }
    // Because the aliases go into an ambient declaration file, imports appear
    // only in types. No require() call or executable JavaScript is generated.
    const aliases = context.libs.map(lib => `declare const ${lib.var}: typeof import(${JSON.stringify(lib.module)});`).join("\n");
    const globalsFile = path.join(ROOT, "node-red-lint.d.cts");
    const declarationsFile = path.join(ROOT, "custom-declare.d.ts");
    add(globalsFile, globals + aliases);
    add(declarationsFile, context.declare);
    add(LINT_FILE, wrapped);
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext, types: [],
        lib: ["lib.es2022.d.ts", "lib.dom.d.ts"], skipLibCheck: true, noEmit: true,
        esModuleInterop: true, allowSyntheticDefaultImports: true,
        strict: context.strict, noImplicitReturns: false, ...context.overrides
    };
    if (!(context.overrides.strictNullChecks ?? context.strict)) {
        options.strictPropertyInitialization = false;
        options.exactOptionalPropertyTypes = false;
    }
    const host = ts.createCompilerHost(options);
    host.getCurrentDirectory = () => ROOT;
    host.getDefaultLibLocation = () => STD;
    host.getDefaultLibFileName = () => path.join(STD, "lib.es2022.full.d.ts");
    host.fileExists = name => files.has(key(name));
    host.readFile = name => files.get(key(name));
    host.directoryExists = name => directories.has(key(name));
    host.getDirectories = name => [...directories].filter(d => d !== key(name) && path.dirname(d) === key(name)).map(d => path.basename(d));
    host.realpath = name => key(name);
    host.getSourceFile = (name, languageVersion) => {
        const content = files.get(key(name));
        return content === undefined ? undefined : ts.createSourceFile(name, content, languageVersion, true);
    };
    host.writeFile = () => { throw new Error("Unexpected emit"); };
    const roots = [LINT_FILE, globalsFile, declarationsFile];
    // @types/node uses global and ambient external-module declarations, so
    // include its entry explicitly rather than discovering arbitrary @types.
    const nodeEntry = path.join(ROOT, "node_modules", "@types", "node", "index.d.ts");
    if (files.has(nodeEntry)) roots.push(nodeEntry);
    else if (!unavailable.includes("Node.js declarations")) unavailable.push("Node.js declarations");
    const program = ts.createProgram(roots, options, host);
    return { program, unavailable: [...new Set(unavailable)] };
}
