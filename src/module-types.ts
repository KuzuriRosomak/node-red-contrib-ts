import * as fs from "node:fs";
import * as path from "node:path";
import { isBuiltin } from "node:module";
import ts from "typescript";

const MAX_MODULES = 16;
const MAX_FILES = 1500;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_OPERATIONS = 30000;
const CACHE_TTL_MS = 30000;
const MAX_CACHE_ENTRIES = 4;

type ModuleStatus = { module: string; status: "loaded" | "builtin" | "unavailable"; version?: string };
type Bundle = { files: Record<string, string>; modules: ModuleStatus[]; typescriptVersion: string };
type Stamp = { mtime: number; size: number; real: string };
type ModuleRoot = { path: string; real: string };
type CacheEntry = { expires: number; bundle: Bundle; stamps: Map<string, Stamp>; directories: Map<string, string | undefined> };

function directoryIdentity(directory: string): string | undefined {
    try {
        const real = fs.realpathSync(directory);
        return fs.statSync(real).isDirectory() ? real : undefined;
    } catch { return undefined; }
}

function moduleRoots(userDir: string): ModuleRoot[] {
    const base = path.resolve(userDir);
    const local = path.join(base, "node_modules");
    const configured = (process.env.NODE_PATH ?? "").split(path.delimiter)
        .filter(directory => path.isAbsolute(directory))
        .map(directory => path.resolve(directory));
    const paths = [...new Set([local, ...configured])];
    if (paths.length > 16) throw new Error("Too many module roots");
    const roots: ModuleRoot[] = [];
    for (const directory of paths) {
        const real = directoryIdentity(directory);
        if (!real) continue;
        if (directory === local && !isWithin(fs.realpathSync(base), real)) {
            throw new Error("Unsupported module root");
        }
        // Never expose an entire filesystem, even if NODE_PATH points there.
        if (real === path.parse(real).root) throw new Error("Unsupported module root");
        if (!roots.some(root => root.real === real)) roots.push({ path: directory, real });
    }
    return roots;
}

function isWithin(parent: string, candidate: string): boolean {
    const relative = path.relative(parent, candidate);
    return relative === "" || (!path.isAbsolute(relative) && relative !== ".." &&
        !relative.startsWith(".." + path.sep));
}

function isDeclaration(file: string): boolean {
    return /\.d\.(?:ts|cts|mts)$/.test(file);
}

// No URLs, absolute/relative paths, package versions, or traversal segments.
export function isModuleName(value: unknown): value is string {
    if (typeof value !== "string" || value.length > 200) return false;
    if (isBuiltin(value)) return true;
    if (!/^(?:@[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$/.test(value)) return false;
    return value.split("/").every(part => part !== "." && part !== "..");
}

function packageName(module: string): string {
    return module.split("/").slice(0, module.startsWith("@") ? 2 : 1).join("/");
}

// This is intentionally more restrictive than the installation policy:
// version-qualified allow entries are not interpreted and deny entries deny
// every version. No package is installed or executed by this endpoint.
function policyAllows(module: string, settings: any): boolean {
    const rules = settings.externalModules?.modules;
    if (!rules) return true;
    const name = packageName(module);
    const matches = (rule: unknown, deny: boolean) => {
        if (typeof rule !== "string") return deny;
        const pos = rule.indexOf("@", 1);
        if (pos !== -1 && !deny) return false;
        const pattern = pos === -1 ? rule : rule.slice(0, pos);
        const escaped = pattern.split("*").map(part =>
            part.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&")
        ).join(".*");
        const re = new RegExp("^" + escaped + "$");
        return re.test(name) || re.test(module);
    };
    if (Array.isArray(rules.denyList) && rules.denyList.some(rule => matches(rule, true))) return false;
    return !Array.isArray(rules.allowList) || rules.allowList.some(rule => matches(rule, false));
}

function safeManifest(content: string): string {
    const input = JSON.parse(content);
    const output: Record<string, unknown> = {};
    for (const key of ["name", "version", "type", "types", "typings", "main", "module", "exports", "imports", "typesVersions"]) {
        if (Object.prototype.hasOwnProperty.call(input, key)) output[key] = input[key];
    }
    return JSON.stringify(output);
}

function collect(userDir: string, modules: string[], moduleRoots: ModuleRoot[]): {
    bundle: Bundle; stamps: Map<string, Stamp>; directories: Map<string, string | undefined>
} {
    const base = path.resolve(userDir);
    // A single logical node_modules tree, with package-level precedence.
    // Never combine files from two installations of the same top-level package.
    const root = path.join(base, "node_modules");
    const directories = new Map<string, string | undefined>();
    const selected = new Map<string, ModuleRoot | undefined>();
    const physicalPaths = new Map<string, string>();
    const files: Record<string, string> = Object.create(null);
    const stamps = new Map<string, Stamp>();
    const reads = new Map<string, string | undefined>();
    const safePaths = new Map<string, string | undefined>();
    const statuses: ModuleStatus[] = [];
    let bytes = 0;
    let operations = 0;
    const started = Date.now();

    function checkBudget(): void {
        if (++operations > MAX_OPERATIONS || Date.now() - started > 3000) {
            throw new Error("Declaration resolution budget exceeded");
        }
    }

    function probeDirectory(directory: string): string | undefined {
        checkBudget();
        if (!directories.has(directory)) directories.set(directory, directoryIdentity(directory));
        return directories.get(directory);
    }

    function selectPackage(name: string): ModuleRoot | undefined {
        if (selected.has(name)) return selected.get(name);
        let choice: ModuleRoot | undefined;
        for (const candidate of moduleRoots) {
            if (probeDirectory(path.join(candidate.path, name))) {
                choice = candidate;
                break;
            }
        }
        selected.set(name, choice);
        return choice;
    }

    function safePath(file: string): string | undefined {
        checkBudget();
        const absolute = path.resolve(file);
        if (!isWithin(root, absolute)) return undefined;
        if (safePaths.has(absolute)) return safePaths.get(absolute);
        const relative = path.relative(root, absolute);
        const name = packageName(relative.split(path.sep).join("/"));
        let real: string | undefined;
        if (isModuleName(name) && !name.includes(":")) {
            const choice = selectPackage(name);
            if (choice) {
                const physical = path.join(choice.path, relative);
                try {
                    const candidate = fs.realpathSync(physical);
                    if (isWithin(choice.real, candidate)) {
                        real = candidate;
                        physicalPaths.set(absolute, physical);
                    }
                } catch { /* Missing path. */ }
            }
        }
        safePaths.set(absolute, real);
        return real;
    }

    function allowedFile(file: string): boolean {
        return isDeclaration(file) || path.basename(file) === "package.json";
    }

    function fileExists(file: string): boolean {
        if (!allowedFile(file)) return false;
        const real = safePath(file);
        if (!real || !allowedFile(real) || isDeclaration(real) !== isDeclaration(file)) return false;
        try { return fs.statSync(real).isFile(); } catch { return false; }
    }

    function directoryExists(directory: string): boolean {
        const absolute = path.resolve(directory);
        if (isWithin(absolute, root)) return true;
        if (!isWithin(root, absolute)) return false;
        const relative = path.relative(root, absolute);
        if (/^@[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(relative)) {
            return moduleRoots.some(candidate => {
                const real = probeDirectory(path.join(candidate.path, relative));
                return real !== undefined && isWithin(candidate.real, real);
            });
        }
        const real = safePath(absolute);
        if (!real) return false;
        try { return fs.statSync(real).isDirectory(); } catch { return false; }
    }

    function readFile(file: string): string | undefined {
        if (!allowedFile(file)) return undefined;
        const absolute = path.resolve(file);
        if (reads.has(absolute)) return reads.get(absolute);
        const real = safePath(absolute);
        if (!real || !allowedFile(real) || isDeclaration(real) !== isDeclaration(file)) return undefined;
        const stat = fs.statSync(real);
        if (!stat.isFile()) return undefined;
        if (stat.size > MAX_FILE_BYTES || bytes + stat.size > MAX_BYTES || stamps.size >= MAX_FILES) {
            throw new Error("Declaration size limit exceeded");
        }
        const content = fs.readFileSync(real, "utf8");
        const relative = path.relative(base, absolute).split(path.sep).join("/");
        if (!relative.startsWith("node_modules/") || /[%?#\\]/.test(relative)) return undefined;
        const output = isDeclaration(file) ? content : safeManifest(content);
        bytes += Math.max(stat.size, Buffer.byteLength(output, "utf8"));
        if (bytes > MAX_BYTES) throw new Error("Declaration size limit exceeded");
        reads.set(absolute, content);
        files[relative] = output;
        const physical = physicalPaths.get(absolute);
        if (physical === undefined) throw new Error("Missing physical path");
        stamps.set(physical, { mtime: stat.mtimeMs, size: stat.size, real });
        return content;
    }

    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        noLib: true,
        types: [],
        noEmit: true,
        preserveSymlinks: true
    };
    const resolutionHost: ts.ModuleResolutionHost = {
        fileExists, readFile, directoryExists,
        getCurrentDirectory: () => base,
        useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames
    };
    const roots = new Set<string>();
    for (const module of modules) {
        if (isBuiltin(module)) {
            statuses.push({ module, status: "builtin" });
            continue;
        }
        const resolve = (mode: ts.ModuleKind.CommonJS | ts.ModuleKind.ESNext) =>
            ts.resolveModuleName(module, path.join(base, "__node_red_types__.cts"),
                options, resolutionHost, undefined, undefined, mode).resolvedModule;
        const commonjs = resolve(ts.ModuleKind.CommonJS);
        const esm = resolve(ts.ModuleKind.ESNext);
        const entries = [commonjs, esm].filter(entry =>
            entry && isDeclaration(entry.resolvedFileName) && fileExists(entry.resolvedFileName));
        if (!entries.length) {
            statuses.push({ module, status: "unavailable" });
            continue;
        }
        for (const entry of entries) if (entry) roots.add(entry.resolvedFileName);
        statuses.push({ module, status: "loaded", version: entries[0]?.packageId?.version });
    }
    if (roots.size) {
        const host = ts.createCompilerHost(options);
        // Override every filesystem-facing read used by the program; in particular
        // do not let the default getSourceFile bypass the restricted readFile.
        host.fileExists = fileExists;
        host.readFile = readFile;
        host.directoryExists = directoryExists;
        host.getCurrentDirectory = () => base;
        host.getDirectories = () => [];
        host.realpath = file => file;
        host.getSourceFile = (file, languageVersion) => {
            const text = readFile(file);
            return text === undefined || !isDeclaration(file) ? undefined :
                ts.createSourceFile(file, text, languageVersion, true);
        };
        // Build the graph, not a full semantic check; Monaco does diagnostics.
        const program = ts.createProgram([...roots], options, host);
        for (const source of program.getSourceFiles()) {
            if (isDeclaration(source.fileName)) readFile(source.fileName);
        }
    }
    // Manifests from unresolved lookups alone are not useful to the editor.
    if (!roots.size) {
        return { bundle: { files: {}, modules: statuses, typescriptVersion: ts.version }, stamps, directories };
    }
    return { bundle: { files, modules: statuses, typescriptVersion: ts.version }, stamps, directories };
}

export function registerModuleTypes(RED: any): void {
    if (!RED.httpAdmin || !RED.auth?.needsPermission) return;
    const cache = new Map<string, CacheEntry>();
    RED.httpAdmin.get("/node-red-contrib-ts/module-types",
        RED.auth.needsPermission("flows.write"),
        (req: any, res: any) => {
            res.set("Cache-Control", "no-store");
            if (RED.settings.functionExternalModules === false) {
                res.status(403).json({ error: "External modules disabled" });
                return;
            }
            let modules: unknown;
            try {
                if (typeof req.query.modules !== "string" || req.query.modules.length > 4096) throw new Error();
                modules = JSON.parse(req.query.modules);
            } catch {
                res.status(400).json({ error: "Invalid module list" });
                return;
            }
            if (!Array.isArray(modules) || !modules.length || modules.length > MAX_MODULES ||
                !modules.every(isModuleName)) {
                res.status(400).json({ error: "Invalid module list" });
                return;
            }
            const names = [...new Set<string>(modules)].sort();
            if (names.some(name => !isBuiltin(name) && !policyAllows(name, RED.settings))) {
                res.status(403).json({ error: "Module denied by configuration" });
                return;
            }
            try {
                const userDir = RED.settings.userDir;
                if (typeof userDir !== "string") throw new Error("No user directory");
                const roots = names.every(isBuiltin) ? [] : moduleRoots(userDir);
                const key = JSON.stringify([userDir, names, roots]);
                const now = Date.now();
                const hit = cache.get(key);
                const valid = hit && hit.expires > now && [...hit.stamps].every(([file, stamp]) => {
                    try {
                        const stat = fs.statSync(file);
                        return fs.realpathSync(file) === stamp.real && stat.mtimeMs === stamp.mtime && stat.size === stamp.size;
                    } catch { return false; }
                });
                if (valid && hit && [...hit.directories].every(([directory, identity]) =>
                    directoryIdentity(directory) === identity)) {
                    res.json(hit.bundle);
                    return;
                }
                cache.delete(key);
                // Builtins continue to use Node-RED's built-in declarations.
                const { bundle, stamps, directories } = names.every(isBuiltin)
                    ? { bundle: { files: {}, modules: names.map(module => ({ module, status: "builtin" as const })), typescriptVersion: ts.version }, stamps: new Map<string, Stamp>(), directories: new Map<string, string | undefined>() }
                    : collect(userDir, names, roots);
                if (bundle.modules.every(module => module.status !== "unavailable")) {
                    while (cache.size >= MAX_CACHE_ENTRIES) {
                        const first = cache.keys().next().value;
                        if (first === undefined) break;
                        cache.delete(first);
                    }
                    cache.set(key, { bundle, stamps, directories, expires: now + CACHE_TTL_MS });
                }
                res.json(bundle);
            } catch {
                // Do not expose filesystem paths or arbitrary package error text.
                res.status(422).json({ error: "Cannot resolve declarations within local package and resource limits" });
            }
        });
}

// The typed lint worker uses the same restricted package graph. It never
// accepts file paths or a user-supplied TypeScript project configuration.
export function getLintModuleTypes(settings: any, names: string[]): Bundle {
    if (!names.length) return { files: {}, modules: [], typescriptVersion: ts.version };
    if (names.length > MAX_MODULES || !names.every(isModuleName)) throw new Error("Invalid modules");
    const permitted = names.filter(name => isBuiltin(name) || (settings.functionExternalModules !== false && policyAllows(name, settings)));
    const denied = names.filter(name => !permitted.includes(name)).map(module => ({ module, status: "unavailable" as const }));
    const builtin = permitted.filter(isBuiltin).map(module => ({ module, status: "builtin" as const }));
    const packages = permitted.filter(name => !isBuiltin(name));
    if (!packages.length) return { files: {}, modules: [...builtin, ...denied], typescriptVersion: ts.version };
    if (typeof settings.userDir !== "string") throw new Error("No user directory");
    const bundle = collect(settings.userDir, packages, moduleRoots(settings.userDir)).bundle;
    return { ...bundle, modules: [...bundle.modules, ...builtin, ...denied] };
}

// Node declarations come from the pinned optional dependency, not from an
// arbitrary user path. Restrict its graph to its actual node_modules root.
export function getLintNodeTypes(): Bundle {
    const manifest = require.resolve("@types/node/package.json");
    // npm may omit an optional dependency and Node may then resolve a global
    // version through NODE_PATH. Do not silently substitute another major.
    if (JSON.parse(fs.readFileSync(manifest, "utf8")).version !== "24.3.0") throw new Error("Pinned Node declarations unavailable");
    const root = path.dirname(path.dirname(path.dirname(manifest)));
    const real = fs.realpathSync(root);
    return collect(path.dirname(root), ["@types/node"], [{ path: root, real }]).bundle;
}
