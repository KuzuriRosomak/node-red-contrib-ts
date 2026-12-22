import * as path from "node:path";
import { Worker } from "node:worker_threads";
import { LINT_FILE, lintWrappedSource, makeLintProgram, validateLintContext } from "./lint-program";
import {
    LINT_MAX_DIAGNOSTICS, LINT_MAX_SOURCE_LENGTH, LINT_RULE_IDS,
    LintRuleId, LintSeverity, LintContext, LintRules, normalizeLintRules, validLintRules, typedRulesEnabled, TYPED_RULE_IDS, STRICT_NULL_RULE
} from "./lint-rules";

type LintDiagnostic = {
    ruleId: string | null;
    severity: Exclude<LintSeverity, "off">;
    message: string;
    line: number;
    column: number;
    endLine: number;
    endColumn: number;
};
type RawDiagnostic = {
    ruleId: string | null;
    severity: number;
    message: string;
    line?: number;
    column?: number;
    endLine?: number;
    endColumn?: number;
    fatal?: boolean;
};
type LintTools = { ESLint: any; parser: any; plugin: any };
let lintTools: LintTools | undefined;

function getLintTools(): LintTools {
    if (lintTools) return lintTools;
    // Optional dependencies are never loaded during node startup or flow
    // execution. Older hosts on which ESLint cannot run retain normal TS.
    const { ESLint } = require("eslint");
    const parser = require("@typescript-eslint/parser");
    const plugin = require("@typescript-eslint/eslint-plugin");
    if (typeof ESLint !== "function" || !parser || !plugin) {
        throw new Error("ESLint unavailable");
    }
    return lintTools = { ESLint, parser, plugin };
}

type LintInput = { code: string; kind: string; rules: LintRules; context?: LintContext };
type LintResult = { status: number; body: Record<string, unknown> };

// Runs in the main thread only for quick syntax linting. Typed checks are
// dispatched to a bounded, isolated worker so they cannot stall flow execution.
export async function analyzeLint(input: LintInput, settings: any = {}): Promise<LintResult> {
    let tools: LintTools;
    try { tools = getLintTools(); }
    catch { return { status: 503, body: { error: "ESLint is unavailable on this Node.js installation" } }; }
    const { code, kind, rules } = input;
    const typed = typedRulesEnabled(rules);
    const params = kind === "function" ? "msg, node" : "";
    const wrapped = typed ? lintWrappedSource(code, kind) : `async function __node_red_lint__(${params}) {\n${code}\n}\n`;
    try {
        const typedResult = typed ? makeLintProgram(wrapped, input.context, settings) : undefined;
        const program = typedResult?.program;
        const eslintRules: Record<string, number> = {};
        for (const id of LINT_RULE_IDS) {
            const severity = rules[id];
            eslintRules[id] = severity === "off" ? 0 : severity === "error" ? 2 : 1;
        }
        // Without strictNullChecks this rule both reports a synthetic configuration
        // error and may produce misleading findings inside the body. Preserve the
        // user's settings, skip only that rule, and explain the prerequisite.
        const skipped = program && rules[STRICT_NULL_RULE] !== "off" &&
            !(program.getCompilerOptions().strictNullChecks ?? program.getCompilerOptions().strict)
            ? [STRICT_NULL_RULE] : [];
        for (const id of skipped) eslintRules[id] = 0;
        // Never load user project configuration or execute fixes. Typed rules
        // receive only our explicitly constructed in-memory Program.
        const engine = new tools.ESLint({
            cwd: __dirname,
            overrideConfigFile: true,
            ignore: false,
            fix: false,
            allowInlineConfig: false,
            overrideConfig: [{
                files: ["**/*.ts", "**/*.cts"],
                languageOptions: {
                    parser: tools.parser,
                    ecmaVersion: "latest",
                    sourceType: "module",
                    parserOptions: { project: false, projectService: false, tsconfigRootDir: __dirname, ...(program ? { programs: [program] } : {}) }
                },
                linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
                plugins: { "@typescript-eslint": tools.plugin },
                rules: eslintRules
            }]
        });
        // Model exactly the async function body that Node-RED executes.
        const results = await engine.lintText(wrapped, { filePath: program ? LINT_FILE : "__node_red_lint__.ts" });
        const messages = (results[0]?.messages ?? []) as RawDiagnostic[];
        const lines = code.split(/\r\n|\n|\r/);
        const maxLine = lines.length;
        const position = (line: number, column: number) => ({
            line: Math.min(maxLine, Math.max(1, line)),
            column: Math.min(lines[Math.min(maxLine, Math.max(1, line)) - 1].length + 1, Math.max(1, column))
        });
        const diagnostics: LintDiagnostic[] = [];
        let truncated = false;
        for (const item of messages) {
            // Report genuine rule results, or a parser error; not
            // warnings about rejected inline configuration comments.
            const severity = item.ruleId === null
                ? (item.fatal ? "error" : "off")
                : LINT_RULE_IDS.includes(item.ruleId as LintRuleId)
                    ? rules[item.ruleId as LintRuleId] : "off";
            if (!severity || severity === "off" || item.line === undefined || item.column === undefined) continue;
            if (item.ruleId !== null && (item.line < 2 || item.line > maxLine + 1)) continue;
            if (diagnostics.length >= LINT_MAX_DIAGNOSTICS) {
                truncated = true;
                break;
            }
            // The synthetic function header adds exactly one line.
            const eof = item.fatal && item.line > maxLine + 1;
            const start = eof ? { line: maxLine, column: lines[maxLine - 1].length + 1 }
                : position(item.line - 1, item.column);
            const end = eof ? { ...start }
                : position((item.endLine ?? item.line) - 1, item.endColumn ?? item.column + 1);
            if (end.line < start.line || (end.line === start.line && end.column < start.column)) {
                end.line = start.line;
                end.column = start.column;
            }
            diagnostics.push({
                ruleId: item.ruleId, severity, message: item.message,
                line: start.line, column: start.column, endLine: end.line, endColumn: end.column
            });
        }
        return { status: 200, body: { eslintVersion: tools.ESLint.version, diagnostics, truncated,
            ...(typedResult ? { typed: { status: typedResult.unavailable.length || skipped.length ? "partial" : "complete", missing: typedResult.unavailable, ...(skipped.length ? { skipped } : {}) } } : {}) } };
    } catch {
        return { status: 422, body: { error: "Cannot lint this source" } };
    }
}

const kinds = ["function", "initialize", "finalize"];
const MAX_ACTIVE_LINTS = 4;
const TYPED_TIMEOUT_MS = 8500;

function runTypedWorker(input: LintInput, settings: any): Promise<LintResult> {
    return new Promise(resolve => {
        let worker: Worker;
        try {
            worker = new Worker(path.join(__dirname, "lint-worker.js"), {
                workerData: { input, settings },
                resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 }
            });
        } catch { resolve({ status: 503, body: { error: "Typed lint worker unavailable" } }); return; }
        let settled = false;
        const finish = (result: LintResult) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            void worker.terminate().catch(() => {}).then(() => resolve(result));
        };
        const timer = setTimeout(() => finish({ status: 422, body: { error: "Typed lint budget exceeded" } }), TYPED_TIMEOUT_MS);
        worker.once("message", (result: LintResult) => finish(result));
        worker.once("error", () => finish({ status: 422, body: { error: "Typed lint worker failed" } }));
        worker.once("exit", () => finish({ status: 422, body: { error: "Typed lint worker exited" } }));
    });
}

export function registerLint(RED: any): void {
    if (!RED.httpAdmin?.post || !RED.auth?.needsPermission) return;
    let active = 0;
    // One typed worker at a time: bound memory usage on Home Assistant.
    let tail: Promise<unknown> = Promise.resolve();
    RED.httpAdmin.post("/node-red-contrib-ts/lint", RED.auth.needsPermission("flows.write"),
        async (req: any, res: any) => {
            res.set("Cache-Control", "no-store");
            const body = req.body;
            if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.code !== "string" ||
                !kinds.includes(body.kind) || !validLintRules(body.rules) || !validateLintContext(body.context)) {
                res.status(400).json({ error: "Invalid lint request" }); return;
            }
            if (Buffer.byteLength(body.code, "utf8") > LINT_MAX_SOURCE_LENGTH) {
                res.status(413).json({ error: "Source exceeds lint size limit" }); return;
            }
            if (active >= MAX_ACTIVE_LINTS) {
                res.status(429).json({ error: "Lint service busy" }); return;
            }
            const input: LintInput = { code: body.code, kind: body.kind, rules: normalizeLintRules(body.rules), context: body.context };
            active++;
            try {
                let result: LintResult;
                if (typedRulesEnabled(input.rules)) {
                    const config = RED.settings ?? {};
                    // Project only trusted configuration fields; never pass the
                    // entire RED settings object or secrets to the worker.
                    const policy = config.externalModules?.modules;
                    const safeList = (list: unknown, deny = false) => Array.isArray(list) ? list.flatMap(item => typeof item === "string" ? [item] : deny ? ["*"] : []) : undefined;
                    const settings = { userDir: config.userDir, functionExternalModules: config.functionExternalModules,
                        externalModules: { modules: { allowList: safeList(policy?.allowList), denyList: safeList(policy?.denyList, true) } } };
                    const queuedAt = Date.now();
                    const queued = tail.then(() => req.aborted || res.destroyed || Date.now() - queuedAt > TYPED_TIMEOUT_MS
                        ? { status: 429, body: { error: "Typed lint queue busy" } } : runTypedWorker(input, settings));
                    tail = queued.catch(() => undefined);
                    result = await queued;
                    if (result.status !== 200 && result.status !== 429) {
                        // Typed analysis must not disable the validated syntax
                        // rules if its optional worker or budget fails.
                        const fallback = { ...input, rules: { ...input.rules } };
                        for (const id of TYPED_RULE_IDS) fallback.rules[id] = "off";
                        result = await analyzeLint(fallback);
                        if (result.status === 200) result.body.typed = { status: "unavailable", missing: [] };
                    }
                } else result = await analyzeLint(input);
                res.status(result.status).json(result.body);
            } catch {
                res.status(422).json({ error: "Cannot lint this source" });
            } finally { active--; }
        });
}
