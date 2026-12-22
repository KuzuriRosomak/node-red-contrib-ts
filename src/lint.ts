import * as path from "node:path";
import {
    LINT_MAX_DIAGNOSTICS, LINT_MAX_SOURCE_LENGTH, LINT_RULE_IDS,
    LintRuleId, LintSeverity, normalizeLintRules, validLintRules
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

const kinds = ["function", "initialize", "finalize"];
const MAX_ACTIVE_LINTS = 4;

export function registerLint(RED: any): void {
    if (!RED.httpAdmin?.post || !RED.auth?.needsPermission) return;
    let active = 0;
    RED.httpAdmin.post("/node-red-contrib-ts/lint",
        RED.auth.needsPermission("flows.write"),
        async (req: any, res: any) => {
            res.set("Cache-Control", "no-store");
            const body = req.body;
            if (!body || typeof body !== "object" || Array.isArray(body) ||
                typeof body.code !== "string" || !kinds.includes(body.kind) ||
                !validLintRules(body.rules)) {
                res.status(400).json({ error: "Invalid lint request" });
                return;
            }
            if (Buffer.byteLength(body.code, "utf8") > LINT_MAX_SOURCE_LENGTH) {
                res.status(413).json({ error: "Source exceeds lint size limit" });
                return;
            }
            if (active >= MAX_ACTIVE_LINTS) {
                res.status(429).json({ error: "Lint service busy" });
                return;
            }
            const rules = normalizeLintRules(body.rules);
            active++;
            try {
                let tools: LintTools;
                try { tools = getLintTools(); }
                catch {
                    res.status(503).json({ error: "ESLint is unavailable on this Node.js installation" });
                    return;
                }
                const eslintRules: Record<string, number> = {};
                for (const id of LINT_RULE_IDS) {
                    const severity = rules[id];
                    eslintRules[id] = severity === "off" ? 0 : severity === "error" ? 2 : 1;
                }
                // Never load user project configuration, execute fixes or
                // enable TypeScript projects. Only our known syntax rules run.
                const engine = new tools.ESLint({
                    cwd: __dirname,
                    overrideConfigFile: true,
                    ignore: false,
                    fix: false,
                    allowInlineConfig: false,
                    overrideConfig: [{
                        files: ["**/*.ts"],
                        languageOptions: {
                            parser: tools.parser,
                            ecmaVersion: "latest",
                            sourceType: "module",
                            parserOptions: { project: false, projectService: false, tsconfigRootDir: __dirname }
                        },
                        linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
                        plugins: { "@typescript-eslint": tools.plugin },
                        rules: eslintRules
                    }]
                });
                // Model exactly the async function body that Node-RED executes.
                const params = body.kind === "function" ? "msg, node" : "";
                const code = body.code as string;
                const wrapped = `async function __node_red_lint__(${params}) {\n${code}\n}\n`;
                const results = await engine.lintText(wrapped, { filePath: "__node_red_lint__.ts" });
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
                res.json({ eslintVersion: tools.ESLint.version, diagnostics, truncated });
            } catch {
                // Do not leak absolute paths or package stack traces.
                res.status(422).json({ error: "Cannot lint this source" });
            } finally {
                active--;
            }
        });
}
